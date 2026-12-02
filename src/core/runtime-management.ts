import { randomUUID } from 'node:crypto';
import type { JsonValue } from './service-types.js';
import type { ServiceLifecycleContext } from './service-lifecycle-types.js';
import { createServiceStateReader } from './service-live-state.js';
import { createHash } from 'node:crypto';
import type {
  AgentAccess, AgentAccessGrant, AgentAccessMutation, ErrorInfo, PendingCleanup, Profile, ProfileDefinition, ProfileRegistration, RuntimeManagementChange,
  RuntimeServiceDefinition, RuntimeServiceRegistration, ServiceRetirement,
} from './types.js';
import type { ServiceInvocationRecord, ServiceRegistration } from './services.js';
import { buildServiceRegistration, isJson, replaceServiceInterface, registerServicePrivateValues, snapshotServiceRegistration } from './services.js';
import { validId } from './config.js';

function problem(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function digest(input: unknown) {
  const serialized = JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, 'en')));
  });
  return createHash('sha256').update(serialized).digest('hex');
}

type ExportResult = { path?: string; error?: ErrorInfo };
interface RegisteredService {
  definition: RuntimeServiceDefinition;
  registration: ServiceRegistration;
  dynamic: boolean;
  work?: Promise<void>;
  action?: string;
  unwatch?: () => void;
  recoveryBlocked?: boolean;
  exported?: ExportResult;
  retirement?: { requestId: string; caller: string };
}

interface AccessState {
  version: number;
  services: AgentAccess['services'];
  bindings: Readonly<Record<string, string>>;
  generations: Map<string, number>;
}

const generationKey = (service: string, operation: string) => JSON.stringify([service, operation]);

const protectedServices = new Set(['agent', 'manage', 'team']);

function validateLifecycle(registration: ServiceRegistration) {
  const lifecycle = registration.lifecycle;
  if (!lifecycle) return;
  if (lifecycle.storage && !['id', 'path', 'format'].every(key => typeof lifecycle.storage![key as keyof typeof lifecycle.storage] === 'string'
    && lifecycle.storage![key as keyof typeof lifecycle.storage].trim())) throw problem('INVALID_CONTRACT', 'Service storage requires identity, path and format');
  if (lifecycle.resources && (!isJson(lifecycle.resources) || Object.entries(lifecycle.resources).some(([key, value]) => !['cpu', 'memoryMb'].includes(key)
    || typeof value !== 'number' || !Number.isFinite(value) || value <= 0))) throw problem('INVALID_CONTRACT', 'Service resources require positive CPU or memory settings');
  if (lifecycle.resources && !lifecycle.validate) throw problem('INVALID_CONTRACT', 'Service resource configuration requires an enforcing backend');
  lifecycle.validate?.(lifecycle.resources);
}


export function createRuntimeManagement({
  profiles, registrations, runtimeId, runDirectory, validateProfile, validateAccess, isClosing, redact, addSecrets, changed, commit, drainService, hasUncertainWrites, exportService, isAgentLive, cancelAccess,
}: {
  runtimeId: string;
  runDirectory: string;
  profiles: Map<string, Profile>;
  registrations: Map<string, ServiceRegistration>;
  validateProfile(id: string, profile: Profile): Profile;
  validateAccess(agentId: string, serviceId: string, operations: readonly string[]): void;
  isClosing(): boolean;
  isAgentLive(agentId: string): boolean;
  cancelAccess(agentId: string, serviceId: string, operations: ReadonlySet<string>): void;
  redact(value: unknown): unknown;
  addSecrets(values: readonly string[]): void;
  drainService(id: string): Promise<void>;
  hasUncertainWrites(id: string): boolean;
  exportService(registration: ServiceRegistration): Promise<ExportResult | undefined>;
  changed(change: RuntimeManagementChange): void;
  commit?(): void;
}) {
  let sequence = 0;
  const definitions = new Map<string, Omit<ProfileDefinition, 'profile'>>(
    [...profiles].map(([id, profile]) => [id, { id, digest: digest(profile), sequence }]),
  );
  const requests = new Map<string, { digest: string; definition: ProfileDefinition }>();

  const serviceRequests = new Map<string, { digest: string; adapter: ServiceRegistration['adapter']; result: RuntimeServiceDefinition }>();
  const services = new Map<string, RegisteredService>();
  const stateReader = createServiceStateReader(redact);
  const unresolvedServices = new Map<string, RuntimeServiceDefinition>();
  const unresolvedDynamic = new Map<string, boolean>();
  const remoteWrites = new Map<string, { serviceId: string; operation: string; operationId: string; state: 'dispatched' | 'unknown' }>();
  const lifecycleRequests = new Map<string, { instanceId?: string; result?: RuntimeServiceDefinition }>();
  const access = new Map<string, AccessState>();
  const accessRequests = new Map<string, { fingerprint: string; access: AgentAccess }>();
  for (const [id, initialRegistration] of registrations) {
    const registration = { ...initialRegistration, instanceId: `${runtimeId}:${id}` };
    registrations.set(id, registration);
    const lifecycle = registration.lifecycle;
    validateLifecycle(registration);
    services.set(id, { registration, definition: { id, manifest: registration.manifest,
      state: lifecycle ? 'registered' : 'ready', instanceId: registration.instanceId, configurationFingerprint: lifecycle?.configurationFingerprint ?? registration.configurationFingerprint, sequence,
      ...(!lifecycle && (registration.provider === 'http' || registration.manifest.endpoint.transport === 'http-json') ? { ownership: 'attached' as const } : {}),
      ...(lifecycle ? { ownership: lifecycle.ownership, implementationId: lifecycle.implementationId,
        storage: lifecycle.storage, resources: lifecycle.resources } : {}),
    }, dynamic: false });
    if (lifecycle) registrations.delete(id);
  }

  function recordRemoteWrite(record: ServiceInvocationRecord) {
    if (!record.attemptId) throw problem('INVALID_CONTRACT', 'Remote write requires an attempt identity');
    if (record.state === 'invocation' && record.outcome === 'pending') {
      remoteWrites.set(record.attemptId, { serviceId: record.serviceId, operation: record.operation, operationId: record.operationId, state: 'dispatched' });
      commit?.();
    } else if (record.requestOutcome === 'unknown') {
      const pending = remoteWrites.get(record.attemptId);
      if (pending) { remoteWrites.set(record.attemptId, { ...pending, state: 'unknown' }); commit?.(); }
    } else if (record.requestOutcome === 'returned' || record.requestOutcome === 'not_executed') {
      if (remoteWrites.delete(record.attemptId)) commit?.();
    }
  }

  function uncertainService(id: string) {
    return hasUncertainWrites(id) || [...remoteWrites.values()].some(write => write.serviceId === id);
  }

  function lifecycleContext(service: RegisteredService, signal: AbortSignal): ServiceLifecycleContext {
    return { runtimeId, serviceId: service.definition.id, runDirectory, signal, state: service.definition.state,
      resource: service.definition.resource, storage: service.definition.storage,
      recordStorage(storage) {
        if (signal.aborted) throw problem('OPERATION_UNKNOWN', 'Service management deadline elapsed');
        if (service.definition.storage && digest(service.definition.storage) !== digest(storage)) throw problem('CONFLICT', 'Service storage identity cannot change');
        service.definition = { ...service.definition, storage: structuredClone(storage) };
        commit?.();
      },
      recordResource(resource) {
        if (signal.aborted) throw problem('OPERATION_UNKNOWN', 'Service management deadline elapsed');
        const value = structuredClone(resource);
        service.definition = { ...service.definition, resource: value };
        commit?.();
      },
    };
  }

  function lifecycleChange(service: RegisteredService, operation: 'service.start' | 'service.stop' | 'service.restart',
    state: RuntimeServiceDefinition['state'], requestId: string, error?: ErrorInfo) {
    const { error: _error, ...prior } = service.definition;
    service.definition = { ...prior, state, sequence: ++sequence, ...(error ? { error } : {}) };
    commit?.();
    changed({ operation, sequence, caller: 'host', requestId, definition: service.definition });
  }

  function managementInput(input: ServiceRetirement) {
    const timeoutMs = input?.timeoutMs ?? 60_000;
    if (!validId(input?.serviceId) || !validId(input.requestId) || input.actorId !== undefined
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
      throw problem('INVALID_CONTRACT', 'Service management requires Host IDs and a bounded timeout');
    }
    if (protectedServices.has(input.serviceId)) throw problem('NOT_ALLOWED', 'Management Service is protected');
    const service = services.get(input.serviceId);
    if (!service) throw problem('NOT_FOUND', 'Service is not registered');
    if (!service.registration.lifecycle) throw problem('NOT_ALLOWED', 'Service does not provide lifecycle management');
    return { service, timeoutMs };
  }

  async function waitForWork(service: RegisteredService, timeoutMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([service.work, new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
    } finally { clearTimeout(timer); }
    return serviceGet(service.definition.id)!;
  }

  function watchDirectory(service: RegisteredService) {
    const serviceId = service.definition.id;
    service.unwatch = service.registration.lifecycle?.watchDirectory?.(definition => {
          if (service.definition.state !== 'ready') return;
          try {
            const next = replaceServiceInterface(service.registration, definition);
            const operationNames = new Set(next.manifest.capabilities.map(capability => capability.operation));
            for (const [agentId, state] of access) {
              const prior = state.services[serviceId] ?? [];
              const removed = prior.filter(operation => !operationNames.has(operation));
              if (!removed.length) continue;
              state.services = { ...state.services, [serviceId]: prior.filter(operation => operationNames.has(operation)) };
              state.version++;
              for (const operation of removed) {
                const key = generationKey(serviceId, operation);
                state.generations.set(key, (state.generations.get(key) ?? 0) + 1);
              }
              cancelAccess(agentId, serviceId, new Set(removed));
            }
            service.registration = next;
            service.definition = { ...service.definition, manifest: service.registration.manifest, sequence: ++sequence };
            registrations.set(serviceId, service.registration);
            commit?.();
            changed({ operation: 'service.start', sequence, caller: 'host', requestId: 'directory-change', definition: service.definition });
          } catch (error) {
            registrations.delete(serviceId);
            if (service.definition.instanceId) stateReader.cancel(service.definition.instanceId);
            lifecycleChange(service, 'service.start', 'blocked', 'directory-change', {
              code: 'INVALID_CONTRACT', message: String(redact((error as Error).message)), retryable: false,
            });
          }
        });
  }

  async function startService(input: ServiceRetirement) {
    const { service, timeoutMs } = managementInput(input);
    const key = JSON.stringify(['start', input.serviceId, input.requestId]);
    const previous = lifecycleRequests.get(key);
    if (previous?.result) return structuredClone(previous.result);
    if (isClosing()) throw problem('NOT_ALLOWED', 'Runtime is unavailable for Service startup');
    if (service.definition.state === 'ready') return serviceGet(input.serviceId)!;
    if (service.work) {
      if (service.action !== 'start') throw problem('CONFLICT', 'Another Service management operation is in progress');
      return waitForWork(service, timeoutMs);
    }
    if (!['registered', 'stopped'].includes(service.definition.state)) throw problem('NOT_ALLOWED', 'Service resource identity requires reconciliation');
    const lifecycle = service.registration.lifecycle!;
    lifecycleRequests.set(key, {});
    service.action = 'start';
    if (service.definition.instanceId) stateReader.reset(service.definition.instanceId);
    service.registration = { ...service.registration, instanceId: `${runtimeId}:${input.serviceId}:${randomUUID()}` };
    service.definition = { ...service.definition, instanceId: service.registration.instanceId };
    lifecycleChange(service, 'service.start', 'starting', input.requestId);
    const controller = new AbortController();
    service.work = (async () => {
      try {
        await lifecycle.prepare(lifecycleContext(service, controller.signal));
        if (lifecycle.discover) {
          service.registration = replaceServiceInterface(service.registration, await lifecycle.discover(lifecycleContext(service, controller.signal)));
          service.definition = { ...service.definition, manifest: service.registration.manifest };
        }
        if (lifecycle.ready && !await lifecycle.ready(lifecycleContext(service, controller.signal))) {
          throw problem('NOT_READY', 'Service did not confirm readiness');
        }
        if (isClosing()) throw problem('NOT_ALLOWED', 'Runtime closed during Service startup');
        lifecycleChange(service, 'service.start', 'ready', input.requestId);
        lifecycleRequests.set(key, { instanceId: service.definition.instanceId, result: serviceGet(input.serviceId)! });
        commit?.();
        registrations.set(input.serviceId, service.registration);
        watchDirectory(service);
      } catch (error) {
        lifecycleChange(service, 'service.start', 'blocked', input.requestId,
          { code: (error as {code?:string}).code ?? 'SERVICE_START_FAILED', message: String(redact((error as Error).message)), retryable: true });
      }
    })().finally(() => { service.work = undefined; service.action = undefined; });
    return waitForWork(service, timeoutMs);
  }

  async function stopService(input: ServiceRetirement) {
    const { service, timeoutMs } = managementInput(input);
    const key = JSON.stringify(['stop', input.serviceId, input.requestId]);
    const previous = lifecycleRequests.get(key);
    if (previous?.result) return structuredClone(previous.result);
    if (previous && previous.instanceId !== service.definition.instanceId) throw problem('CONFLICT', 'Service management request belongs to an earlier instance');
    if (service.definition.state === 'stopped') return serviceGet(input.serviceId)!;
    if (service.work) {
      if (service.action !== 'stop') throw problem('CONFLICT', 'Another Service management operation is in progress');
      return waitForWork(service, timeoutMs);
    }
    if (service.definition.state === 'retired') throw problem('NOT_ALLOWED', 'Service is retired');
    if (service.recoveryBlocked) throw problem('RECOVERY_BLOCKED', 'Original Service identity must be reconciled before stop');
    lifecycleRequests.set(key, { instanceId: service.definition.instanceId });
    registrations.delete(input.serviceId);
    if (service.definition.instanceId) stateReader.cancel(service.definition.instanceId);
    service.unwatch?.();
    service.unwatch = undefined;
    service.action = 'stop';
    lifecycleChange(service, 'service.stop', 'stopping', input.requestId);
    service.work = (async () => {
      try {
        await drainService(input.serviceId);
        if (uncertainService(input.serviceId) && !await confirmRemoteDrain(service.registration)) {
          throw problem('OPERATION_UNKNOWN', 'Service write convergence is unconfirmed');
        }
        await service.registration.lifecycle!.stop(lifecycleContext(service, new AbortController().signal));
        lifecycleChange(service, 'service.stop', 'stopped', input.requestId);
        lifecycleRequests.set(key, { instanceId: service.definition.instanceId, result: serviceGet(input.serviceId)! });
        commit?.();
      } catch (error) {
        lifecycleChange(service, 'service.stop', 'stopping', input.requestId,
          { code: (error as {code?:string}).code ?? 'SERVICE_STOP_FAILED', message: String(redact((error as Error).message)), retryable: true });
      }
    })().finally(() => { service.work = undefined; service.action = undefined; });
    return waitForWork(service, timeoutMs);
  }

  async function restartService(input: ServiceRetirement) {
    const stopped = await stopService(input);
    if (stopped.state !== 'stopped') return stopped;
    return startService(input);
  }

  async function serviceHealth(id: string): Promise<JsonValue> {
    const service = services.get(id);
    if (!service) throw problem('NOT_FOUND', 'Service is not registered');
    if (!service.registration.lifecycle?.health) throw problem('NOT_ALLOWED', 'Service does not provide a health probe');
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const health = await Promise.race([
        service.registration.lifecycle.health(lifecycleContext(service, controller.signal)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => {
          controller.abort();
          reject(problem('OPERATION_UNKNOWN', 'Service health probe timed out'));
        }, 30_000); }),
      ]);
      if (!isJson(health)) throw problem('INVALID_CONTRACT', 'Service health must return serializable public data');
      service.definition = { ...service.definition, health: structuredClone(health), sequence: ++sequence };
      commit?.();
      changed({ operation: 'service.health', sequence, caller: 'host', requestId: randomUUID(), definition: service.definition });
      return structuredClone(health);
    } finally { clearTimeout(timer); }
  }

  async function prepareAll() {
    for (const [id, service] of services) {
      if (!service.registration.lifecycle) continue;
      const prepared = await startService({ serviceId: id, requestId: 'runtime-prepare' });
      if (prepared.state !== 'ready') throw problem(prepared.error?.code ?? 'NOT_READY', prepared.error?.message ?? 'Service startup is pending');
    }
  }

  function profileGet(id: string): ProfileDefinition | null {
    const definition = definitions.get(id);
    return definition ? redact({ ...definition, profile: profiles.get(id)! }) as ProfileDefinition : null;
  }

  function profileList() {
    return [...definitions.keys()].map(id => profileGet(id)!);
  }

  async function registerProfile(input: ProfileRegistration) {
    if (!validId(input?.id) || !validId(input?.requestId)) {
      throw problem('INVALID_CONTRACT', 'Profile registration requires a valid ID and requestId');
    }
    const { id, profile, requestId, actorId } = input;
    const caller = actorId === undefined ? 'host' : `agent:${actorId}`;
    const key = JSON.stringify([caller, id, requestId]);
    let definitionDigest;
    try { definitionDigest = digest(profile); }
    catch { throw problem('INVALID_CONTRACT', 'Profile definition cannot be serialized'); }
    const previous = requests.get(key);
    if (previous) {
      if (previous.digest !== definitionDigest) throw problem('CONFLICT', 'Profile request has different parameters');
      return structuredClone(previous.definition);
    }
    if (isClosing()) throw problem('NOT_ALLOWED', 'Runtime is closing');
    if (actorId !== undefined && !isAgentLive(actorId)) throw problem('NOT_ALLOWED', 'Registration caller is unavailable');
    if (definitions.has(id)) throw problem('CONFLICT', 'Profile ID is already registered');
    let snapshot;
    try { snapshot = validateProfile(id, profile); }
    catch (error) { throw problem('INVALID_CONTRACT', redact((error as Error).message) as string); }
    profiles.set(id, snapshot);
    definitions.set(id, { id, digest: digest(snapshot), sequence: ++sequence, ...(actorId ? { actorId } : {}) });
    const definition = profileGet(id)!;
    requests.set(key, { digest: definitionDigest, definition });
    commit?.();
    changed({ operation: 'profile.register', sequence, caller, requestId, definition });
    return structuredClone(definition);
  }

  function serviceGet(id: string): RuntimeServiceDefinition | null {
    const entry = services.get(id);
    const definition = entry?.definition ?? unresolvedServices.get(id);
    return definition ? redact(definition) as RuntimeServiceDefinition : null;
  }

  function serviceList() {
    return [...new Set([...services.keys(), ...unresolvedServices.keys()])].map(id => serviceGet(id)!);
  }

  function listServiceState() {
    return [...services].map(([name, service]) => ({ name, supported: !!service.registration.adapter.readState }));
  }

  function readServiceState(name: string) {
    const service = services.get(name);
    const instanceId = service?.definition.instanceId;
    return stateReader.read(service && instanceId ? {
      instanceId,
      readState: service.registration.adapter.readState,
      ready: () => !isClosing() && service.definition.state === 'ready' && service.definition.instanceId === instanceId && registrations.has(name),
    } : undefined);
  }

  async function registerService(parameters: RuntimeServiceRegistration) {
    const input = parameters && 'name' in parameters ? {
      requestId: parameters.requestId, actorId: parameters.actorId,
      registration: buildServiceRegistration(parameters.name, parameters.service, { toolMode: parameters.toolMode }),
      deploymentRef: parameters.name, implementationId: 'registered-service',
      ownership: 'run' as const,
    } : parameters;
    const id = input?.registration?.manifest?.id;
    if (!validId(id) || !validId(input.requestId) || !validId(input.deploymentRef) || !validId(input.implementationId)
      || !['run', 'external'].includes(input.ownership)) {
      throw problem('INVALID_CONTRACT', 'Service registration requires IDs, implementation and ownership');
    }
    if (protectedServices.has(id)) throw problem('NOT_ALLOWED', 'Management Service ID is reserved');
    const { requestId, registration, deploymentRef, implementationId, ownership, actorId } = input;
    const caller = actorId === undefined ? 'host' : `agent:${actorId}`;
    const key = JSON.stringify([caller, id, requestId]);
    let fingerprint;
    try { fingerprint = digest({ manifest: registration.manifest, deploymentRef, implementationId, ownership }); }
    catch { throw problem('INVALID_CONTRACT', 'Service definition cannot be serialized'); }
    const previous = serviceRequests.get(key);
    if (previous) {
      if (previous.digest !== fingerprint || (!('name' in parameters) && previous.adapter !== registration.adapter)) throw problem('CONFLICT', 'Service request has different parameters');
      return serviceGet(id) ?? redact(previous.result) as RuntimeServiceDefinition;
    }
    if (isClosing()) throw problem('NOT_ALLOWED', 'Runtime is closing');
    if (actorId !== undefined && !isAgentLive(actorId)) throw problem('NOT_ALLOWED', 'Registration caller is unavailable');
    if (services.has(id)) throw problem('CONFLICT', 'Service ID is already registered');
    const snapshot = { ...snapshotServiceRegistration(registration), instanceId: `${runtimeId}:${id}:${randomUUID()}` };
    const definition: RuntimeServiceDefinition = {
      id, manifest: snapshot.manifest, instanceId: snapshot.instanceId, deploymentRef, implementationId: snapshot.lifecycle?.implementationId ?? implementationId,
      ownership: snapshot.lifecycle?.ownership ?? (snapshot.provider === 'http' || snapshot.manifest.endpoint.transport === 'http-json' ? 'attached' : ownership),
      configurationFingerprint: snapshot.lifecycle?.configurationFingerprint ?? snapshot.configurationFingerprint, storage: snapshot.lifecycle?.storage, resources: snapshot.lifecycle?.resources,
      state: snapshot.lifecycle ? 'registered' : 'ready', sequence: ++sequence, ...(actorId ? { actorId } : {}),
    };
    validateLifecycle(snapshot);
    if (!snapshot.lifecycle) registrations.set(id, snapshot);
    services.set(id, { registration: snapshot, definition, dynamic: true });
    registerServicePrivateValues(new Map([[id, snapshot]]), addSecrets);
    serviceRequests.set(key, { digest: fingerprint, adapter: registration.adapter, result: definition });
    commit?.();
    changed({ operation: 'service.register', sequence, caller, requestId, definition });
    if (snapshot.lifecycle) return startService({ serviceId: id, requestId });
    return serviceGet(id)!;
  }

  function updateRetirement(service: RegisteredService, state: 'retiring' | 'retired', error?: ErrorInfo) {
    const { error: _error, ...prior } = service.definition;
    service.definition = { ...prior, state, sequence: ++sequence, ...(error ? { error } : {}) };
    commit?.();
    changed({ operation: 'service.retire', sequence, ...service.retirement!, definition: service.definition });
  }

  async function retireService(input: ServiceRetirement) {
    const timeoutMs = input?.timeoutMs ?? 60_000;
    if (!validId(input?.serviceId) || !validId(input.requestId)
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
      throw problem('INVALID_CONTRACT', 'Service retirement requires IDs and a bounded timeout');
    }
    const { serviceId, requestId, actorId } = input;
    const caller = actorId === undefined ? 'host' : `agent:${actorId}`;
    if (protectedServices.has(serviceId)) throw problem('NOT_ALLOWED', 'Management Service cannot be retired');
    const service = services.get(serviceId);
    if (!service) throw problem('NOT_FOUND', 'Service is not registered');
    if (actorId !== undefined && !isAgentLive(actorId)) throw problem('NOT_ALLOWED', 'Retirement caller is unavailable');
    if (!['retiring', 'retired'].includes(service.definition.state)) {
      if (service.work) await waitForWork(service, timeoutMs);
      if (service.work) return serviceGet(serviceId)!;
      registrations.delete(serviceId);
      if (service.definition.instanceId) stateReader.cancel(service.definition.instanceId);
      service.unwatch?.();
      service.unwatch = undefined;
      service.retirement = { requestId, caller };
      updateRetirement(service, 'retiring');
    }
    if (service.definition.state === 'retiring') {
      if (service.recoveryBlocked) {
        updateRetirement(service, 'retiring', { code: 'RECOVERY_BLOCKED', message: 'Original Service identity is unconfirmed', retryable: true });
        return serviceGet(serviceId)!;
      }
      service.work ??= (async () => {
        await drainService(serviceId);
        if (uncertainService(serviceId) && !await confirmRemoteDrain(service.registration)) {
          updateRetirement(service, 'retiring', {
            code: 'OPERATION_UNKNOWN', message: 'Remote Service write convergence is unconfirmed', retryable: true,
          });
          return;
        }
        const result = await exportService(service.registration);
        service.exported = result;
        if (result?.error) service.definition = { ...service.definition, observationError: result.error };
        try {
          await service.registration.lifecycle?.stop(lifecycleContext(service, new AbortController().signal));
          updateRetirement(service, 'retired');
        } catch (error) {
          updateRetirement(service, 'retiring', { code: (error as {code?:string}).code ?? 'SERVICE_STOP_FAILED',
            message: String(redact((error as Error).message)), retryable: true });
        }
      })().finally(() => { service.work = undefined; });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([service.work, new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
      } finally { clearTimeout(timer); }
    }
    return serviceGet(serviceId)!;
  }

  async function confirmRemoteDrain(registration: ServiceRegistration) {
    const confirm = registration.adapter.confirmQuiescent;
    if (!confirm) return false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(() => confirm({ signal: controller.signal })),
        new Promise<false>(resolve => { timer = setTimeout(() => {
          controller.abort();
          resolve(false);
        }, 30_000); }),
      ]) === true;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  function ownedRetirements() {
    return [...services.values()].filter(service => service.dynamic || service.registration.lifecycle !== undefined || service.retirement !== undefined || uncertainService(service.definition.id));
  }

  async function retireAll(timeoutMs: number) {
    await Promise.all(ownedRetirements().map(({ definition }) => retireService({
      serviceId: definition.id, requestId: 'runtime-close', timeoutMs,
    })));
  }

  function pendingServices(): PendingCleanup[] {
    return [...ownedRetirements().filter(service => service.definition.state !== 'retired').map(({ definition }) => ({
      kind: 'service' as const, id: definition.id, action: 'retire-service' as const, ...(definition.error ? { error: definition.error } : {}),
      ...(definition.deploymentRef ? { resourceKey: definition.deploymentRef } : {}),
    })), ...[...unresolvedServices.values()].filter(definition => definition.state !== 'retired').map(definition => ({
      kind: 'service' as const, id: definition.id, action: 'retire-service' as const,
      error: { code: 'RECOVERY_BLOCKED', message: 'Original Service adapter, storage or identity is unavailable', retryable: true },
    }))];
  }

  function initAccess(agentId: string, services: AgentAccess['services'], bindings?: AccessState['bindings']) {
    if (access.has(agentId)) return;
    access.set(agentId, { version: 0, services, bindings: bindings ?? {}, generations: new Map() });
  }

  function accessGet(agentId: string): AgentAccess | null {
    const entry = access.get(agentId);
    if (!entry) return null;
    return { agentId, version: entry.version, services: Object.fromEntries(Object.entries(entry.services)
      .filter(([serviceId]) => registrations.has(serviceId)).map(([serviceId, operations]) => [serviceId, [...operations]])) };
  }

  async function mutateAccess(kind: 'grant' | 'revoke', input: AgentAccessGrant, caller = 'host') {
    const binding = input?.binding;
    if (!validId(input?.agentId) || !validId(input.serviceId) || !validId(input.requestId)
      || !Array.isArray(input.operations) || !input.operations.length || !input.operations.every(validId)
      || new Set(input.operations).size !== input.operations.length
      || (binding !== undefined && (kind === 'revoke' || typeof binding !== 'string' || !binding))) {
      throw problem('INVALID_CONTRACT', 'Access mutation requires an Agent, Service, operations and requestId');
    }
    const { agentId, serviceId, requestId } = input;
    const operations = [...input.operations].sort();
    const key = JSON.stringify([kind, caller, agentId, serviceId, requestId]);
    const fingerprint = digest({ operations, binding });
    const previous = accessRequests.get(key);
    if (previous) {
      if (fingerprint !== previous.fingerprint) throw problem('CONFLICT', 'Access request has different parameters');
      return structuredClone(previous.access);
    }
    const state = access.get(agentId);
    if (!state) throw problem('NOT_FOUND', 'Agent is not registered');
    if (kind === 'grant' && (isClosing() || !isAgentLive(agentId))) throw problem('NOT_ALLOWED', 'Agent cannot receive new access');
    const registration = kind === 'grant' ? registrations.get(serviceId) : services.get(serviceId)?.registration;
    if (!registration || operations.some(operation => !registration.manifest.capabilities.some(item => item.operation === operation))) {
      throw problem('INVALID_CONTRACT', 'Service or operation is unavailable');
    }
    const existingBinding = Object.hasOwn(state.bindings, serviceId) ? state.bindings[serviceId] : undefined;
    if (binding !== undefined && existingBinding !== undefined && binding !== existingBinding) {
      throw problem('CONFLICT', 'Service binding cannot be replaced');
    }
    if (kind === 'grant') {
      try { validateAccess(agentId, serviceId, operations); }
      catch (error) { throw problem('INVALID_CONTRACT', redact((error as Error).message) as string); }
    }
    const prior = new Set(Object.hasOwn(state.services, serviceId) ? state.services[serviceId] : []);
    const affected = operations.filter(operation => kind === 'grant' ? !prior.has(operation) : prior.has(operation));
    const bind = binding !== undefined && existingBinding === undefined;
    if (affected.length || bind) {
      const version = ++state.version;
      for (const operation of affected) {
        if (kind === 'grant') prior.add(operation);
        else prior.delete(operation);
        state.generations.set(generationKey(serviceId, operation), version);
      }
      const next = { ...state.services };
      if (prior.size) Object.defineProperty(next, serviceId, { value: [...prior], enumerable: true, configurable: true });
      else delete next[serviceId];
      state.services = next;
      if (bind) {
        addSecrets([binding]);
        state.bindings = { ...state.bindings, [serviceId]: binding };
      }
      if (kind === 'revoke') cancelAccess(agentId, serviceId, new Set(affected));
    }
    const result = accessGet(agentId)!;
    accessRequests.set(key, { fingerprint, access: result });
    if (affected.length || bind) ++sequence;
    commit?.();
    if (affected.length || bind) changed({
      operation: kind === 'grant' ? 'access.grant' : 'access.revoke', sequence, caller, requestId,
      access: result, serviceId, operations,
    });
    return structuredClone(result);
  }

  function bridgeAccess(agentId: string) {
    const state = access.get(agentId)!;
    return { services: state.services, bindings: state.bindings, accessVersion: state.version,
      accessGeneration: (serviceId: string, operation: string) => state.generations.get(generationKey(serviceId, operation)) ?? 0 };
  }

  function checkpoint() {
    return { sequence, remoteWrites: [...remoteWrites],
      profiles: [...definitions].map(([id, definition]) => [id, { ...definition, profile: profiles.get(id)! }] as const),
      profileRequests: [...requests], lifecycleRequests: [...lifecycleRequests],
      services: [...[...services].map(([id, { definition, dynamic, retirement, exported, recoveryBlocked }]) => [id, { definition, dynamic, retirement, exported, recoveryBlocked }] as const),
        ...[...unresolvedServices].map(([id, definition]) => [id, { definition, dynamic: unresolvedDynamic.get(id) ?? true, retirement: undefined, exported: undefined }] as const)],
      serviceRequests: [...serviceRequests].map(([key, { digest, result }]) => [key, { digest, result }] as const),
      access: [...access].map(([id, state]) => [id, { ...state, generations: [...state.generations] }] as const),
      accessRequests: [...accessRequests],
    };
  }

  async function restore(state: ReturnType<typeof checkpoint>,
    resolveService: (definition: RuntimeServiceDefinition) => Promise<ServiceRegistration | undefined>, cleanupOnly = false) {
    const blocked: string[] = [];
    sequence = state.sequence;
    for (const [attemptId, write] of state.remoteWrites ?? []) remoteWrites.set(attemptId, { ...write, state: 'unknown' });
    for (const [key, entry] of state.lifecycleRequests ?? []) lifecycleRequests.set(key, entry);
    const restoredAdapters = new Map<string, ServiceRegistration>();
    for (const [id, stored] of state.services) {
      const registration = (stored.dynamic ? await resolveService(stored.definition) : services.get(id)?.registration ?? registrations.get(id));
      const lifecycle = registration?.lifecycle;
      const configurationFingerprint = lifecycle?.configurationFingerprint ?? registration?.configurationFingerprint;
      const configurationMatches = stored.definition.configurationFingerprint === undefined
        ? cleanupOnly || configurationFingerprint === undefined
        : configurationFingerprint === stored.definition.configurationFingerprint && (registration?.recoverySupported ?? true);
      const identityMatches = configurationMatches && (!stored.definition.implementationId || (lifecycle
        ? lifecycle.implementationId === stored.definition.implementationId && (!lifecycle.storage || digest(lifecycle.storage) === digest(stored.definition.storage ?? null))
        : !['managed', 'attached'].includes(stored.definition.ownership ?? '') || stored.definition.ownership === 'attached'));
      if (!registration || !identityMatches || (!registration.directoryPending && digest(registration.manifest) !== digest(stored.definition.manifest))) {
        if (stored.definition.state !== 'retired') blocked.push(id);
        registrations.delete(id);
        services.delete(id);
        unresolvedServices.set(id, { ...stored.definition, state: stored.definition.state === 'retired' ? 'retired' : 'blocked' });
        unresolvedDynamic.set(id, stored.dynamic);
        continue;
      }
      const snapshot = stored.dynamic ? snapshotServiceRegistration(registration) : registration;
      registerServicePrivateValues(new Map([[id, snapshot]]), addSecrets);
      restoredAdapters.set(id, snapshot);
      const restored: RegisteredService = { ...stored, registration: { ...snapshot, instanceId: stored.definition.instanceId } };
      services.set(id, restored);
      registrations.delete(id);
      if (lifecycle && stored.definition.state !== 'retired') {
        try {
          const state = await lifecycle.restore?.(lifecycleContext(restored, AbortSignal.timeout(30_000))) ?? 'blocked';
          if (state === 'ready' && lifecycle.discover) {
            restored.registration = replaceServiceInterface(restored.registration, await lifecycle.discover(lifecycleContext(restored, AbortSignal.timeout(30_000))));
            if (digest(restored.registration.manifest) !== digest(stored.definition.manifest)) throw problem('RECOVERY_BLOCKED', 'Recovered Service interface differs from original');
          }
          restored.recoveryBlocked = state === 'blocked';
          if (state === 'blocked') {
            blocked.push(id);
            restored.definition = { ...restored.definition, state: 'blocked' };
          } else if (state === 'disconnected') {
            restored.definition = { ...restored.definition, state: 'blocked', error: {
              code: 'SERVICE_NOT_READY', message: 'Original Service connection is unavailable; the owned instance can be stopped', retryable: false,
            } };
          } else if (!cleanupOnly && stored.definition.state === 'ready' && state === 'ready') {
            restored.definition = { ...restored.definition, state: 'ready' };
            registrations.set(id, restored.registration);
            watchDirectory(restored);
          } else if (!cleanupOnly && stored.definition.state === 'ready' && state === 'stopped') {
            // Restart is explicit. A recovered stopped instance remains unavailable until the Host starts it.
            restored.definition = { ...restored.definition, state: 'stopped' };
          }
        } catch {
          restored.recoveryBlocked = true;
          restored.definition = { ...restored.definition, state: 'blocked' };
          blocked.push(id);
        }
      } else if (stored.definition.state === 'ready' && !cleanupOnly) registrations.set(id, restored.registration);
    }
    for (const [id, { profile, ...definition }] of state.profiles) {
      profiles.set(id, profile);
      definitions.set(id, definition);
    }
    for (const [key, entry] of state.profileRequests) requests.set(key, entry);
    for (const [key, entry] of state.serviceRequests) {
      const registration = restoredAdapters.get(entry.result.id);
      if (registration) serviceRequests.set(key, { ...entry, adapter: registration.adapter });
    }
    for (const [key, entry] of state.accessRequests) accessRequests.set(key, entry);
    for (const [id, { generations, ...entry }] of state.access) {
      addSecrets(Object.values(entry.bindings));
      access.set(id, { ...entry, generations: new Map(generations) });
    }
    return blocked;
  }

  return {
    profiles: Object.freeze({ register: (input: ProfileRegistration) => registerProfile(input), get: profileGet, list: profileList }),
    services: Object.freeze({ register: (input: RuntimeServiceRegistration) => registerService(input), get: serviceGet, list: serviceList,
      listState: listServiceState, readState: readServiceState,
      start: startService, stop: stopService, restart: restartService, health: serviceHealth,
      retire: (input: ServiceRetirement) => retireService(input) }),
    access: Object.freeze({ get: accessGet,
      grant: (input: AgentAccessGrant) => mutateAccess('grant', input), revoke: (input: AgentAccessMutation) => mutateAccess('revoke', input) }),
    mutateAccess, initAccess, bridgeAccess, checkpoint, restore,
    recordRemoteWrite, prepareAll, retireAll, pendingServices, knowsService: (id: string) => services.has(id),
    cancelServiceStateReads: () => stateReader.cancel(),
    retiredExports: () => ownedRetirements().flatMap(({ definition, exported }) => exported ? [{ serviceId: definition.id, ...exported }] : []),
    profileDigest: (id: string) => definitions.get(id)?.digest,
    snapshot: () => ({ sequence, profiles: profileList(), services: serviceList(), access: [...access.keys()].map(id => accessGet(id)!) }),
  };
}
