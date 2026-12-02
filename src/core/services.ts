import { createHash, randomUUID } from 'node:crypto';
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ServiceLifecycle } from './service-lifecycle-types.js';
import type { JsonValue, ServiceManifest, ServiceCaller, ServiceRequest, ServiceAdapter, ServiceCallMetadata,
  ServiceDefinition, ServiceInterface, ServiceProvider, ServicePublicError, ServiceRegistrationOptions, ServiceReply, ServiceToolMode } from './service-types.js';
export type * from './service-types.js';
import { ERROR_CODES, AnySwarmError } from '../errors.js';
import { HttpResponseLimitError, requestHttp } from '../protocol/http-request.js';

export const SERVICE_IDENTIFIER = /^[a-z][a-z0-9_-]{0,127}$/;
export interface ServiceRegistration {
  manifest: ServiceManifest;
  adapter: ServiceAdapter;
  lifecycle?: ServiceLifecycle;
  instanceId?: string;
  toolMode?: ServiceToolMode;
  provider?: ServiceProvider;
  directoryPending?: boolean;
  configurationFingerprint?: string;
  recoverySupported?: boolean;
}

export interface AdapterMetadata {
  transport: 'http-json';
  timeoutMs: number;
}

export interface ServiceInvocation {
  operation: string;
  attemptId?: string;
  input: unknown;
  envelope: { operation_id: string };
  caller: ServiceCaller;
  signal?: AbortSignal;
  recordService?: (record: ServiceInvocationRecord) => void;
  assertAuthorized?: () => void;
  trackCompletion?: (completion: Promise<void>) => void;
}

export interface ServiceInvocationRecord {
  /** One Bridge HTTP attempt, independent of the logical operation identity. */
  attemptId?: string;
  accessVersion?: number;
  runtimeId: string;
  agentId: string;
  profile: string;
  serviceId: string;
  operation: string;
  operationId: string;
  state: string;
  outcome: string;
  requestOutcome?: ServiceCallMetadata['requestOutcome'];
  failureSource?: ServiceCallMetadata['failureSource'];
  error?: { code: string; retryable: boolean };
}

interface ServiceFailure extends Error {
  code?: string;
  retryable?: boolean;
  details?: { request_outcome?: string; [key: string]: unknown };
}

const registryEntries = new WeakMap<ServiceRegistry, Map<string, () => Readonly<ServiceRegistration>>>();
const legacyDefinitions = new WeakMap<ServiceDefinition, Readonly<ServiceRegistration>>();
const validators = new WeakMap<ServiceManifest, Map<string, { input: ValidateFunction; output: ValidateFunction }>>();
const adapterMetadata = new WeakMap<ServiceAdapter, Readonly<AdapterMetadata>>();
const adapterPrivateValues = new WeakMap<ServiceAdapter, readonly string[]>();

/** Register host authentication material with the private trace redactor. */
export function registerServicePrivateValues(registrations: ReadonlyMap<string, ServiceRegistration>, register: (values: readonly string[]) => void) {
  for (const { adapter } of registrations.values()) register(adapterPrivateValues.get(adapter) ?? []);
}

/** Internal non-credential effective adapter configuration for run evidence. */
export function getAdapterMetadata(adapter: ServiceAdapter): Readonly<AdapterMetadata> | undefined { return adapterMetadata.get(adapter); }

export function isJson(value: unknown, seen = new Set<object>(), depth = 0): value is JsonValue {
  if (depth > 64) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object' || seen.has(value) || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) return false;
  seen.add(value);
  const valid = Object.values(value).every(item => isJson(item, seen, depth + 1));
  seen.delete(value);
  return valid;
}

function compile(manifest: ServiceManifest) {
  const options = { strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true, addUsedSchema: false };
  const draft7 = new Ajv(options);
  const draft2020 = new Ajv2020(options);
  const compileSchema = (schema: Record<string, unknown>) => {
    const { $schema } = schema;
    return ($schema === 'https://json-schema.org/draft/2020-12/schema' || $schema === 'https://json-schema.org/draft/2020-12/schema#'
      ? draft2020 : draft7).compile(schema);
  };
  return new Map(manifest.capabilities.map(capability => {
    const input = compileSchema(capability.input_schema);
    const output = compileSchema(capability.output_schema);
    if (('$async' in input && input.$async) || ('$async' in output && output.$async)) invalid('Asynchronous Service schemas are unsupported');
    return [capability.operation, { input, output }];
  }));
}

function invalid(message: string): never {
  throw new AnySwarmError(ERROR_CODES.INVALID_CONTRACT, message);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function validateManifest(input: unknown, builtin = false, allowsEmpty = false): ServiceManifest {
  if (!record(input) || !isJson(input) || typeof input.id !== 'string' || !SERVICE_IDENTIFIER.test(input.id) || (input.id === 'agent' && !builtin)) {
    invalid('Service id must be a valid identifier and agent is reserved');
  }
  if (![input.title, input.purpose, input.provider_version].every(nonempty)) {
    invalid('Service requires title, purpose and provider_version');
  }
  if (input.contract_version !== '2') {
    const actual = input.contract_version === undefined ? 'missing' : typeof input.contract_version === 'string'
      ? JSON.stringify(input.contract_version.slice(0, 64)) : input.contract_version === null ? 'null'
        : ['number', 'boolean'].includes(typeof input.contract_version) ? String(input.contract_version) : typeof input.contract_version;
    invalid(`Service contract_version must be "2"; received ${actual}`);
  }
  if (!record(input.endpoint) || !['in-process', 'http-json'].includes(input.endpoint.transport as string)) {
    invalid('Service endpoint transport must be in-process or http-json');
  }
  if (input.endpoint.transport === 'http-json') {
    let url;
    try { url = new URL(input.endpoint.url as string); } catch { invalid('HTTP Service endpoint requires a valid URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
      invalid('HTTP Service endpoint must use HTTP(S) without embedded credentials or fragment');
    }
  }
  if (!Array.isArray(input.capabilities) || (!allowsEmpty && input.capabilities.length === 0)) {
    invalid('Service requires at least one capability');
  }
  const names = new Set();
  const operations = new Set();
  for (const capability of input.capabilities) {
    if (!record(capability) || typeof capability.name !== 'string' || !SERVICE_IDENTIFIER.test(capability.name) || typeof capability.operation !== 'string' || !SERVICE_IDENTIFIER.test(capability.operation) ||
        !nonempty(capability.description) || !['read', 'write'].includes(capability.side_effect as string) ||
        typeof capability.idempotent !== 'boolean' || !record(capability.help) || !nonempty(capability.help.when) ||
        !record(capability.input_schema) || !record(capability.output_schema) || !Array.isArray(capability.errors)) {
      invalid('Service capability requires valid identity, help, schemas, effect, idempotency and errors');
    }
    if (capability.timeout_ms !== undefined && (typeof capability.timeout_ms !== 'number' || !Number.isSafeInteger(capability.timeout_ms) || capability.timeout_ms < 1 || capability.timeout_ms > 86_400_000)) invalid('Service timeout_ms must be between 1 and 86400000');
    if (capability.help.ref !== undefined && !nonempty(capability.help.ref)) invalid('Service help ref must be nonempty');
    if (capability.path !== undefined && (typeof capability.path !== 'string' || !capability.path.startsWith('/') ||
        capability.path.includes('..') || capability.path.startsWith('//') || /[?#\\]/.test(capability.path))) invalid('Service capability path must be a relative HTTP route');
    if (capability.errors.some(error => !record(error) || !nonempty(error.code) || typeof error.retryable !== 'boolean')) {
      invalid('Service errors require code and retryable');
    }
    if (names.has(capability.name) || operations.has(capability.operation)) invalid('Service capability names and operations must be unique');
    names.add(capability.name);
    operations.add(capability.operation);
  }
  try { return freeze(structuredClone(input)) as unknown as ServiceManifest; } catch { invalid('Service manifest must contain cloneable data'); }
}

function compileManifest(manifest: ServiceManifest) {
  try { validators.set(manifest, compile(manifest)); }
  catch { invalid('Service schemas must compile as strict synchronous JSON Schema draft-07 or 2020-12 without remote resolution'); }
  return manifest;
}

function serviceManifest(name: string, service: ServiceInterface, endpoint: ServiceManifest['endpoint'], pending = false): ServiceManifest {
  if (!record(service) || !nonempty(service.description) || !record(service.operations)) invalid('Service requires a description and an operation map');
  const capabilities = Object.entries(service.operations).map(([operation, operationDefinition]) => {
    if (!record(operationDefinition) || !nonempty(operationDefinition.description)) invalid('Service operation requires a description');
    return {
      operation, name: operation, description: operationDefinition.description,
      input_schema: operationDefinition.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false },
      output_schema: operationDefinition.outputSchema ?? {},
      side_effect: operationDefinition.sideEffect ?? 'write', idempotent: operationDefinition.idempotent ?? false,
      help: { when: operationDefinition.usage ?? operationDefinition.description }, errors: [],
      ...(operationDefinition.timeoutMs === undefined ? {} : { timeout_ms: operationDefinition.timeoutMs }),
    };
  });
  return compileManifest(validateManifest({
    id: name, title: service.description, purpose: service.description, endpoint, capabilities,
    // This shape is internal to the retained Bridge discovery protocol.
    contract_version: '2', provider_version: 'interface',
  }, false, pending));
}

function registrationFactory(name: string, definition: ServiceDefinition, options: ServiceRegistrationOptions) {
  if (!definition || typeof definition.create !== 'function' ||
      !['in-process', 'http', 'mcp', 'cli'].includes(definition.provider)) invalid('Service requires a provider and an adapter factory');
  if (!options || typeof options !== 'object' || Array.isArray(options) || (options.toolMode !== undefined && !['direct', 'code', 'cli'].includes(options.toolMode))) invalid('Service toolMode must be direct, code or cli');
  const legacy = legacyDefinitions.get(definition);
  if (legacy) {
    if (legacy.manifest.id !== name) invalid('Legacy manifest identity must match the registration name');
    return () => captureRegistration({ ...legacy, toolMode: options.toolMode ?? legacy.toolMode });
  }
  const { provider, discoversOperations: directoryPending, create, configurationFingerprint, recoverySupported } = definition;
  if ((configurationFingerprint !== undefined && !nonempty(configurationFingerprint)) || (recoverySupported !== undefined && typeof recoverySupported !== 'boolean')) invalid('Service recovery metadata must have a configuration fingerprint and boolean support');
  if (directoryPending !== undefined && typeof directoryPending !== 'boolean') invalid('Service discoversOperations must be boolean');
  const endpoint = definition.endpoint ?? { transport: 'in-process' };
  const manifest = serviceManifest(name, definition.interface ?? { description: 'Discover provider operations at Runtime startup', operations: {} }, endpoint, directoryPending);
  const { toolMode } = options;
  return () => {
    const { adapter, lifecycle } = create.call(definition);
    if (directoryPending && !lifecycle?.discover) invalid('Discovered Service operations require a lifecycle discover hook');
    return captureRegistration({ manifest, adapter, lifecycle, provider, toolMode, directoryPending, configurationFingerprint, recoverySupported });
  };
}

export function buildServiceRegistration(name: string, definition: ServiceDefinition, options: ServiceRegistrationOptions = {}) {
  return registrationFactory(name, definition, options)();
}

export function replaceServiceInterface(registration: Readonly<ServiceRegistration>, definition: ServiceInterface): Readonly<ServiceRegistration> {
  return Object.freeze({ ...registration, directoryPending: false,
    manifest: serviceManifest(registration.manifest.id, definition, registration.manifest.endpoint, true) });
}

export class ServiceRegistry {
  constructor() {
    registryEntries.set(this, new Map());
  }

  register(name: string, definition: ServiceDefinition, options: ServiceRegistrationOptions = {}): void {
    const create = registrationFactory(name, definition, options);
    const entries = registryEntries.get(this)!;
    if (entries.has(name)) throw new AnySwarmError(ERROR_CODES.CONFLICT, `Service is already registered: ${name}`);
    entries.set(name, create);
  }

  /** @deprecated Migrate with register(name, definition), or adapt existing Service hosts explicitly. */
  registerService(..._legacy: unknown[]): never {
    return invalid('Use ServiceRegistry.register(name, definition). Wrap existing manifest adapters with serviceFromManifest.');
  }
}

/** Adapt an existing manifest-based integration while it retains the original provider contract. */
export function serviceFromManifest(registration: ServiceRegistration): [string, ServiceDefinition] {
  const snapshot = snapshotServiceRegistration(registration);
  const definition: ServiceDefinition = {
    provider: snapshot.manifest.endpoint.transport === 'http-json' ? 'http' : 'in-process',
    create: () => ({ adapter: snapshot.adapter, lifecycle: snapshot.lifecycle }),
  };
  legacyDefinitions.set(definition, snapshot);
  return [snapshot.manifest.id, definition];
}

// Internal Core assembly only; the public registry continues to reject agent.
export function builtinAgentRegistration(manifest: ServiceManifest, adapter: ServiceAdapter): Readonly<ServiceRegistration> {
  if (manifest.id !== 'agent') invalid('Built-in registration must be agent');
  const snapshot = validateManifest(manifest, true);
  validators.set(snapshot, compile(snapshot));
  return Object.freeze({ manifest: snapshot, adapter: Object.freeze(adapter) });
}

export function createInProcessAdapter(implementation: ServiceAdapter): ServiceAdapter {
  if (!implementation || typeof implementation.invoke !== 'function') invalid('In-process Service requires invoke(request)');
  if (implementation.exportState !== undefined && typeof implementation.exportState !== 'function') invalid('Service exportState must be a function');
  return captureRegistration({ adapter: implementation } as ServiceRegistration).adapter;
}

function captureLifecycle(lifecycle: ServiceLifecycle): ServiceLifecycle {
  const { ownership, implementationId, configurationFingerprint, storage, resources } = lifecycle;
  const hooks = ['prepare', 'discover', 'ready', 'health', 'stop', 'restore', 'validate', 'watchDirectory'] as const;
  if (!['managed', 'attached'].includes(ownership) || !nonempty(implementationId) ||
      typeof lifecycle.prepare !== 'function' || typeof lifecycle.stop !== 'function' ||
      hooks.some(hook => lifecycle[hook] !== undefined && typeof lifecycle[hook] !== 'function')) {
    invalid('Service lifecycle requires ownership, implementationId and prepare/stop hooks');
  }
  const bound = Object.fromEntries(hooks.flatMap(hook => lifecycle[hook] ? [[hook, lifecycle[hook].bind(lifecycle)]] : []));
  return Object.freeze({ ownership, implementationId, ...(configurationFingerprint ? { configurationFingerprint } : {}),
    ...(storage ? { storage: freeze(structuredClone(storage)) } : {}),
    ...(resources ? { resources: freeze(structuredClone(resources)) } : {}),
    ...bound,
  }) as ServiceLifecycle;
}

function captureRegistration({ adapter, lifecycle, ...registration }: ServiceRegistration): Readonly<ServiceRegistration> {
  if (!adapter || typeof adapter.invoke !== 'function') invalid('Service adapter requires invoke(request)');
  for (const hook of ['invokeReply', 'readState', 'exportStateMetadata'] as const) {
    if (adapter[hook] !== undefined && typeof adapter[hook] !== 'function') invalid(`Service ${hook} must be a function`);
  }
  if (adapter.exportState !== undefined && typeof adapter.exportState !== 'function') invalid('Service exportState must be a function');
  if (adapter.confirmQuiescent !== undefined && typeof adapter.confirmQuiescent !== 'function') invalid('Service confirmQuiescent must be a function');
  const captured = Object.freeze({ invoke: adapter.invoke.bind(adapter),
    ...(adapter.invokeReply ? { invokeReply: adapter.invokeReply.bind(adapter) } : {}),
    ...(adapter.readState ? { readState: adapter.readState.bind(adapter) } : {}),
    ...(adapter.exportStateMetadata ? { exportStateMetadata: adapter.exportStateMetadata.bind(adapter) } : {}),
    ...(adapter.exportState ? { exportState: adapter.exportState.bind(adapter) } : {}),
    ...(adapter.confirmQuiescent ? { confirmQuiescent: adapter.confirmQuiescent.bind(adapter) } : {}) });
  const metadata = getAdapterMetadata(adapter);
  if (metadata) adapterMetadata.set(captured, metadata);
  const privateValues = adapterPrivateValues.get(adapter);
  if (privateValues) adapterPrivateValues.set(captured, privateValues);
  return Object.freeze({ ...registration, adapter: captured, ...(lifecycle ? { lifecycle: captureLifecycle(lifecycle) } : {}) });
}

export function snapshotServiceRegistration(registration: ServiceRegistration): Readonly<ServiceRegistration> {
  const manifest = compileManifest(validateManifest(registration?.manifest, false, registration?.directoryPending === true));
  return captureRegistration({ ...registration, manifest });
}

export function snapshotServiceRegistry(services: ServiceRegistry): Map<string, Readonly<ServiceRegistration>> {
  if (!registryEntries.has(services)) invalid('services must be a ServiceRegistry');
  return new Map([...registryEntries.get(services)!].map(([id, registration]) => [id, registration()]));
}

function schemaPropertyNames(value: unknown, names = new Set<string>()): Set<string> {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'properties' && child && typeof child === 'object') {
        for (const property of Object.keys(child)) names.add(property);
      }
      schemaPropertyNames(child, names);
    }
  }
  return names;
}

function jsonType(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function inputValidation(errors: ErrorObject[] | null | undefined, input: unknown, schema: unknown) {
  if (!errors?.length) return [{ pointer: '', expected: 'JSON value', actual: jsonType(input) }];
  const names = schemaPropertyNames(schema);
  return errors.slice(0, 5).map(error => {
    const parts = error.instancePath.slice(1).split('/').filter(Boolean).map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'));
    let value = input;
    const path = parts.map(part => {
      const index = Array.isArray(value) && /^\d+$/.test(part);
      value = value && typeof value === 'object' && Object.hasOwn(value, part)
        ? (value as Record<string, unknown>)[part] : undefined;
      return index || names.has(part) ? part.replaceAll('~', '~0').replaceAll('/', '~1') : '*';
    });
    let expected = error.keyword;
    if (error.keyword === 'type') expected = error.params.type;
    if (error.keyword === 'required') {
      const property = error.params.missingProperty;
      path.push(names.has(property) ? property.replaceAll('~', '~0').replaceAll('/', '~1') : '*');
      expected = 'required property';
      value = undefined;
    }
    if (error.keyword === 'additionalProperties') {
      path.push('*');
      expected = 'only declared properties';
      value = value && typeof value === 'object' && Object.hasOwn(value, error.params.additionalProperty)
        ? (value as Record<string, unknown>)[error.params.additionalProperty] : undefined;
    }
    if (error.keyword === 'pattern') expected = `pattern ${String(error.params.pattern).slice(0, 200)}`;
    if (error.keyword === 'format') expected = `format ${error.params.format}`;
    if ('allowedValue' in error.params) expected += ' ' + JSON.stringify(error.params.allowedValue).slice(0, 200);
    if ('allowedValues' in error.params) expected += ' ' + JSON.stringify(error.params.allowedValues).slice(0, 200);
    if (typeof error.params.limit === 'number') expected += ` ${error.params.comparison ?? ''}${error.params.limit}`;
    return { pointer: path.length ? '/' + path.join('/') : '', expected, actual: jsonType(value) };
  });
}

export class ServiceTransportError extends Error {
  readonly code: string;
  readonly details?: JsonValue;

  constructor(code: string, message: string, details?: JsonValue) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function validProviderReply(reply: unknown): reply is ServiceReply {
  if (!isJson(reply) || !record(reply)) return false;
  if (reply.content !== undefined && (!Array.isArray(reply.content) ||
      reply.content.some(block => !record(block) || !nonempty(block.type)))) return false;
  if (reply.ok === true) return Object.hasOwn(reply, 'result');
  return reply.ok === false && record(reply.error) && nonempty(reply.error.code) && nonempty(reply.error.message) &&
    (reply.error.retryable === undefined || typeof reply.error.retryable === 'boolean');
}

function containsPrivateAdapterValue(adapter: ServiceAdapter, value: unknown) {
  const secrets = adapterPrivateValues.get(adapter);
  if (!secrets?.length) return false;
  const json = JSON.stringify(value);
  return secrets.some(secret => secret.length > 0 &&
    [secret, encodeURIComponent(secret.toWellFormed())].some(form => json.includes(JSON.stringify(form).slice(1, -1))));
}

function publicError(error: ServicePublicError): ServicePublicError {
  return { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }),
    ...(error.retryable === undefined ? {} : { retryable: error.retryable }) };
}

// One invocation only. Service business logic owns idempotency and retries.
export async function invokeServiceReply(registration: ServiceRegistration, {
  operation, input, envelope, attemptId = randomUUID(), caller, signal, recordService, assertAuthorized, trackCompletion,
}: ServiceInvocation, timeoutMs = 30_000): Promise<ServiceReply> {
  const { manifest, adapter } = registration;
  const capability = manifest.capabilities.find(item => item.operation === operation);
  const operationId = envelope.operation_id;
  const identity = { service_id: manifest.id, operation, operation_id: operationId };
  const emit = (state: string, outcome: string, meta?: ServiceCallMetadata, error?: ServicePublicError) => recordService?.({
    runtimeId: caller.runtimeId, agentId: caller.agentId, profile: caller.profile,
    serviceId: manifest.id, operation, operationId, attemptId, state, outcome,
    ...(meta ? { requestOutcome: meta.requestOutcome, failureSource: meta.failureSource } : {}),
    ...(error ? { error: { code: error.code, retryable: error.retryable ?? false } } : {}),
  });
  function fail(error: ServicePublicError, requestOutcome: ServiceCallMetadata['requestOutcome'],
    failureSource: NonNullable<ServiceCallMetadata['failureSource']>, content?: NonNullable<ServiceReply['content']>): ServiceReply {
    if (containsPrivateAdapterValue(adapter, { error, content })) {
      error = { code: 'SERVICE_OUTPUT_INVALID', message: 'Service reply contained protected Host data' };
      content = undefined;
      requestOutcome = 'unknown';
      failureSource = 'bridge';
    }
    const meta = { operationId, attemptId, requestOutcome, failureSource };
    const visible = failureSource === 'service' && requestOutcome === 'returned' ? error : {
      ...error, retryable: error.retryable ?? false,
      details: { ...identity, request_outcome: requestOutcome, ...(isJson(error.details) && record(error.details) ? error.details : {}) },
    };
    emit(requestOutcome === 'not_executed' ? 'validation' : 'settled', requestOutcome, meta, visible);
    return { ok: false, error: visible, ...(content ? { content } : {}), meta };
  }
  emit('validation', 'pending');
  if (!capability) return fail({ code: 'NOT_FOUND', message: 'Service operation is not registered' }, 'not_executed', 'bridge');
  const rules = validators.get(manifest)!.get(operation)!;
  const jsonInput = isJson(input);
  if (!jsonInput || !rules.input(input)) {
    return fail({ code: 'SERVICE_INPUT_INVALID', message: 'Service input violates its schema', details: {
      ...identity, request_outcome: 'not_executed', validation: inputValidation(jsonInput ? rules.input.errors : undefined, input, capability.input_schema),
      remedy: 'Read the operation help and correct the indicated input. Use --stdin or --input for explicit JSON types.',
    } }, 'not_executed', 'bridge');
  }
  emit('validation', 'passed');
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let invoked = false;
  try {
    if (controller.signal.aborted) return fail({ code: 'NOT_ALLOWED', message: 'Service caller has closed' }, 'not_executed', 'bridge');
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ServiceTransportError('SERVICE_TIMEOUT', 'Service invocation timed out'));
        controller.abort();
      }, capability.timeout_ms ?? getAdapterMetadata(adapter)?.timeoutMs ?? timeoutMs);
      controller.signal.addEventListener('abort', () => reject(new ServiceTransportError('SERVICE_UNAVAILABLE', 'Service invocation was aborted')), { once: true });
    });
    emit('invocation', 'pending');
    const invocation = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      invoked = true;
      const request: ServiceRequest = {
        manifest, capability, input: structuredClone(input), envelope: Object.freeze({ operation_id: operationId }), caller: Object.freeze({ ...caller }),
        signal: controller.signal, assertAuthorized: () => {
          if (controller.signal.aborted) throw new AnySwarmError('NOT_ALLOWED', 'Service caller authority was revoked');
          assertAuthorized?.();
        },
      };
      return adapter.invokeReply ? adapter.invokeReply(request) : { ok: true, result: await adapter.invoke(request) };
    });
    trackCompletion?.(invocation.then(() => {}, () => {}));
    const response = await Promise.race([invocation, deadline]);
    if (!validProviderReply(response)) {
      return fail({ code: 'SERVICE_OUTPUT_INVALID', message: 'Service reply violates the provider contract' }, 'unknown', 'bridge');
    }
    if (!response.ok) return fail(publicError(response.error), 'returned', 'service', response.content);
    if (containsPrivateAdapterValue(adapter, { result: response.result, content: response.content })) {
      return fail({ code: 'SERVICE_OUTPUT_INVALID', message: 'Service reply contained protected Host data' }, 'unknown', 'bridge');
    }
    if (!rules.output(response.result)) {
      return fail({ code: 'SERVICE_OUTPUT_INVALID', message: 'Service output violates its schema', details: {
        validation: inputValidation(rules.output.errors, response.result, capability.output_schema),
      } }, 'unknown', 'bridge');
    }
    const meta = { operationId, attemptId, requestOutcome: 'returned' } as const;
    emit('settled', 'succeeded', meta);
    return { ok: true, result: response.result, ...(response.content ? { content: response.content } : {}), meta };
  } catch (caught) {
    const error = caught as ServiceFailure | undefined;
    if (!invoked) {
      return fail({ code: 'NOT_ALLOWED', message: 'Service caller is unavailable' }, 'not_executed', 'bridge');
    }
    if (caught instanceof ServiceTransportError) {
      return fail(publicError(caught), 'unknown', caught.code === 'SERVICE_OUTPUT_INVALID' ? 'bridge' : 'transport');
    }
    const declared = capability.errors.find(item => item.code === error?.code);
    if (declared || (caught instanceof AnySwarmError && !registration.provider)) {
      const details = isJson(error?.details) ? error.details : undefined;
      const requestOutcome = details && record(details) && details.request_outcome === 'unknown' ? 'unknown' : 'returned';
      return fail(publicError({
        code: error?.code ?? 'SERVICE_UNAVAILABLE', message: error?.message ?? 'Service operation failed', details,
        retryable: declared?.retryable ?? error?.retryable ?? false,
      }), requestOutcome, requestOutcome === 'unknown' ? 'transport' : 'service');
    }
    return fail({ code: 'SERVICE_UNAVAILABLE', message: 'Service invocation failed', retryable: false }, 'unknown', 'service');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/** Business result helper for the in-process compatibility paths. Bridge uses the full reply. */
export async function invokeService(registration: ServiceRegistration, invocation: ServiceInvocation, timeoutMs?: number): Promise<JsonValue> {
  const reply = await invokeServiceReply(registration, invocation, timeoutMs);
  if (reply.ok) return reply.result;
  const { operation, envelope } = invocation;
  const details = { ...(record(reply.error.details) ? reply.error.details : {}), service_id: registration.manifest.id,
    operation, operation_id: envelope.operation_id, request_outcome: reply.meta!.requestOutcome };
  throw new AnySwarmError(reply.error.code, reply.error.message, details, { retryable: reply.error.retryable });
}

export type ServiceHandler = (input: JsonValue, context: ServiceRequest) => JsonValue | Promise<JsonValue>;

export function inProcessService(definition: ServiceInterface, handlers: Readonly<Record<string, ServiceHandler>>,
  observation?: Pick<ServiceAdapter, 'readState'>): ServiceDefinition {
  if (!record(handlers) || !record(definition?.operations) ||
      Object.keys(handlers).length !== Object.keys(definition.operations).length ||
      Object.keys(definition.operations).some(operation => !Object.hasOwn(handlers, operation) || typeof handlers[operation] !== 'function')) {
    invalid('In-process Service requires exactly one handler for each operation');
  }
  const snapshot = Object.freeze({ ...handlers });
  const readState = observation?.readState;
  if (readState !== undefined && typeof readState !== 'function') invalid('Service readState must be a function');
  return { interface: definition, provider: 'in-process', create: () => ({
    adapter: { invoke: request => snapshot[request.capability.operation](request.input, request),
      ...(readState ? { readState: readState.bind(observation) } : {}) },
  }) };
}

/** Bind an explicit provider-reply handler without inspecting arbitrary business values. */
export function createServiceReplyAdapter(invokeReply: NonNullable<ServiceAdapter['invokeReply']>): ServiceAdapter {
  return Object.freeze({ invokeReply, async invoke(request: ServiceRequest) {
    const reply = await invokeReply(request);
    if (reply.ok) return reply.result;
    throw new AnySwarmError(reply.error.code, reply.error.message, reply.error.details, { retryable: reply.error.retryable });
  } });
}

export function setAdapterPrivateValues(adapter: ServiceAdapter, values: readonly string[]): void {
  adapterPrivateValues.set(adapter, values);
}

const SERVICE_RESPONSE_LIMIT = 2 * 1024 * 1024;

async function readServiceResponse(response: Response, maxBytes: number): Promise<JsonValue> {
  const reader = response.body?.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          void reader.cancel().catch(() => {});
          throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'HTTP Service response exceeds the configured size limit');
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
  }
  return parseHttpServiceJson(Buffer.concat(chunks).toString('utf8'));
}

export interface HttpServiceRequest {
  path: string;
  method: string;
  headers?: Readonly<Record<string, string>>;
  body?: JsonValue;
}
export interface HttpServiceOptions {
  url: string;
  token?: string;
  maxResponseBytes?: number;
  /** Stable application identity for configuration captured by request/response mapping closures. */
  recoveryIdentity?: JsonValue;
  operations: Readonly<Record<string, (input: JsonValue, context: ServiceRequest) => HttpServiceRequest>>;
  mapResponse?(response: { status: number; body: JsonValue }, context: ServiceRequest): ServiceReply | Promise<ServiceReply>;
}

export function httpService(contract: ServiceInterface, options: HttpServiceOptions): ServiceDefinition {
  const { token, maxResponseBytes = SERVICE_RESPONSE_LIMIT, mapResponse } = options;
  let base;
  try { base = new URL(options.url); } catch { return invalid('HTTP Service requires a valid URL'); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.hash || base.search ||
      (token !== undefined && !nonempty(token)) || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > SERVICE_RESPONSE_LIMIT) {
    invalid('HTTP Service requires a credential-free HTTP(S) URL, optional Host token and response limit up to 2 MiB');
  }
  if (!record(options.operations) || Object.keys(options.operations).length !== Object.keys(contract.operations).length ||
      Object.keys(contract.operations).some(operation => !Object.hasOwn(options.operations, operation) || typeof options.operations[operation] !== 'function')) {
    invalid('HTTP Service requires exactly one request mapping for each operation');
  }
  if (options.recoveryIdentity !== undefined && !isJson(options.recoveryIdentity)) invalid('HTTP recoveryIdentity must be JSON');
  const operations = { ...options.operations };
  const compatibility = { recoverable: options.recoveryIdentity !== undefined, fingerprint: 'http:' + createHash('sha256').update(JSON.stringify({
    url: base.href, token, maxResponseBytes,
    operations: Object.entries(operations).sort(([a], [b]) => a.localeCompare(b)).map(([name, map]) => [name, map.toString()]),
    mapResponse: mapResponse?.toString(), recoveryIdentity: options.recoveryIdentity,
  })).digest('hex') };
  return { interface: contract, provider: 'http', configurationFingerprint: compatibility.fingerprint, recoverySupported: compatibility.recoverable, endpoint: { transport: 'http-json', url: base.href }, create() {
    const adapter = createServiceReplyAdapter(async request => {
      const mapped = operations[request.capability.operation](request.input, request);
      if (typeof mapped?.path !== 'string' || !mapped.path.startsWith('/') || /^[/][\\/]/.test(mapped.path) ||
          typeof mapped.method !== 'string' || !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(mapped.method) ||
          (mapped.body !== undefined && !isJson(mapped.body))) invalid('HTTP Service operation returned an invalid request mapping');
      const url = new URL(mapped.path, base);
      if (url.origin !== base.origin || url.username || url.password || url.hash) invalid('HTTP Service request path must stay within the configured origin');
      const headers = new Headers(mapped.headers);
      if (!headers.has('accept')) headers.set('accept', 'application/json');
      if (mapped.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
      if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
      request.assertAuthorized();
      const response = await sendHttpService(url, { method: mapped.method, headers: Object.fromEntries(headers), signal: request.signal,
        ...(mapped.body === undefined ? {} : { body: JSON.stringify(mapped.body) }), maxResponseBytes });
      const body = parseHttpServiceJson(response.text);
      if (mapResponse) return mapResponse({ status: response.status!, body }, request);
      if (!response.ok) throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'HTTP Service returned an unsuccessful status', { status: response.status ?? 0 });
      return { ok: true, result: body };
    });
    if (token !== undefined) setAdapterPrivateValues(adapter, [token]);
    return { adapter };
  } };
}

async function sendHttpService(url: string | URL, options: Parameters<typeof requestHttp>[1]) {
  try { return await requestHttp(url, options); }
  catch (error) {
    const message = error instanceof HttpResponseLimitError ? 'HTTP Service response exceeds the configured size limit' : 'HTTP Service is unavailable';
    throw new ServiceTransportError('SERVICE_UNAVAILABLE', message);
  }
}

function parseHttpServiceJson(text: string): JsonValue {
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'HTTP Service returned invalid JSON'); }
}

/** Adapter for existing TaskPool Service hosts using the v2 envelope. */
export interface HttpJsonAdapterOptions {
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}
export function createHttpJsonAdapter({ token, timeoutMs = 30_000, fetchImpl = globalThis.fetch }: HttpJsonAdapterOptions = {}): ServiceAdapter {
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 86_400_000 ||
      (token !== undefined && !nonempty(token))) invalid('HTTP adapter requires a bounded timeout, fetch and optional host token');
  const adapter = createServiceReplyAdapter(async ({ manifest, capability, input, envelope, caller, signal, assertAuthorized }) => {
    if (manifest.endpoint.transport !== 'http-json') invalid('HTTP adapter requires an HTTP Service endpoint');
    const base = manifest.endpoint.url.replace(/\/$/, '');
    assertAuthorized();
    let response: Response, body: JsonValue;
    try {
      response = await fetchImpl(base + (capability.path ?? `/v2/${capability.operation}`), {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', accept: 'application/json', 'idempotency-key': envelope.operation_id,
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
        body: JSON.stringify({ input, envelope, caller }),
      });
      body = await readServiceResponse(response, SERVICE_RESPONSE_LIMIT);
    } catch (error) {
      if (error instanceof ServiceTransportError) throw error;
      throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'HTTP Service is unavailable');
    }
    if (response.ok && record(body) && body.ok === true && Object.hasOwn(body, 'result')) return { ok: true, result: body.result as JsonValue };
    if (record(body) && record(body.error)) {
      const { code, message, details } = body.error;
      const declared = capability.errors.find(item => item.code === code);
      if (declared && nonempty(message)) {
        return { ok: false, error: { code: declared.code, message, retryable: declared.retryable, ...(isJson(details) ? { details } : {}) } };
      }
    }
    const code = response.status === 401 || response.status === 403 ? 'NOT_ALLOWED' : response.status === 504 ? 'SERVICE_TIMEOUT' : 'SERVICE_UNAVAILABLE';
    throw new ServiceTransportError(code, 'HTTP Service invocation failed', { status: response.status });
  });
  adapterMetadata.set(adapter, Object.freeze({ transport: 'http-json', timeoutMs }));
  if (token !== undefined) setAdapterPrivateValues(adapter, [token]);
  return adapter;
}
