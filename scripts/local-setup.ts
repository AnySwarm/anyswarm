import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  checkSetupHost, checkHostTools, checkLocalDocker, checkLocalProvider, discoverMacCallback, ensureLocalProvider, localExecdImage, localEgressImage, localProviderImage, resolveLocalEnvironment,
  type DiagnosticCheck,
} from './local-environment.js';
import { runLocalSmoke } from './local-setup-smoke.js';
import type { createSubagentsHarness } from '../examples/subagents/business.js';
import { prepareWorkerImage } from './local-setup-worker.js';
import { selectExecutorDriver } from '../src/core/sandbox/executor-driver.js';
import { workerImageFor } from '../src/core/worker-image.js';
import type { ExecutorSelection } from '../src/core/executor-adapter.js';
import { checkLocalExecutor, findExecutorEntry, type LocalExecutorSelection } from '../src/core/sandbox/local-executor.js';
import { resolveFilePolicy, type ResolvedFilePolicy } from '../src/core/file-policy.js';
import { claimOpenSandboxBackend, createSandbox } from '../src/core/sandbox/opensandbox-backend.js';
import { snapshotModel } from '../src/core/model/model-access.js';
import { modelClientProtocol } from '../src/core/model/model-transport.js';
import type { SandboxConfig } from '../src/core/backend-config.js';
import { loadAnySwarmConfig, loopbackLifecycle, saveSandboxConnection } from '../src/core/sandbox/sandbox-connection.js';
import type { LocalCommand } from './anyswarm-arguments.js';

type ProjectConfig = Parameters<typeof createSubagentsHarness>[0];
type Provider = Awaited<ReturnType<typeof ensureLocalProvider>>;
type Smoke = Awaited<ReturnType<typeof runLocalSmoke>>;
type Timing = { id: string; elapsedMs: number; cached?: boolean };
type Model = { configuration: 'complete' | 'missing' | 'invalid'; verification: 'not-verified'; remedy?: string };

function modelState(config: ProjectConfig, executor: string): Model {
  if (config.models === undefined) return { configuration: 'missing', verification: 'not-verified' };
  const aliases = new Set([config.rootModel ?? config.model ?? 'default', config.childModel ?? config.model ?? 'default']);
  const routes = [...aliases].map(alias => config.models?.[alias]);
  let configuration: Model['configuration'] = routes.some(route => !route) ? 'invalid' : 'complete';
  for (const route of routes) {
    const upstream = route?.upstream?.url;
    if (!upstream) {
      if (configuration !== 'invalid') configuration = 'missing';
      continue;
    }
    try { snapshotModel(route!, executor); }
    catch { configuration = 'invalid'; }
  }
  return { configuration, verification: 'not-verified' };
}

function checkProjectRuntime(config: ProjectConfig, sandbox: SandboxConfig): DiagnosticCheck {
  try {
    // The real backend validates every infrastructure field without allocating.
    // Missing model endpoints are reported separately while preparing the host.
    claimOpenSandboxBackend(createSandbox(sandbox), {
      executor: config.executor, connection: config.connection,
      filePolicy: config.filePolicy,
      models: Object.fromEntries(Object.entries(config.models ?? { default: { provider: 'openai', model: 'gpt-5.4', upstream: { url: '', headers: {} } } })
        .map(([alias, route]) => [alias, route.upstream?.url ? route : {
          ...route,
          upstream: { headers: route.upstream?.headers ?? {},
            url: modelClientProtocol(route.protocol) === 'chat-completions' ? 'http://127.0.0.1/v1/chat/completions' : 'http://127.0.0.1/v1/responses' },
        }])),
    });
    return { id: 'config.runtime', ok: true, detail: 'The editable Sandbox and Runtime configuration satisfies the Core startup contract.' };
  } catch {
    if (sandbox.isolation?.disk) {
      return { id: 'config.runtime', ok: false, detail: 'The OpenSandbox API policy cannot enforce a workspace disk limit.',
        remedy: 'Remove the legacy exact Workspace quota, or provide a trusted Provider that enforces it. File transfer budgets do not enforce disk capacity.' };
    }
    return { id: 'config.runtime', ok: false, detail: 'The editable Sandbox and Runtime configuration violates the Core startup contract.',
      remedy: 'Check endpoint URLs, Bridge and Gateway addresses, resource quantities and the selected isolation policy.' };
  }
}

function bootstrapTimings() {
  const value = process.env.ANYSWARM_SETUP_BOOTSTRAP;
  delete process.env.ANYSWARM_SETUP_BOOTSTRAP;
  if (value) {
    try {
      return JSON.parse(value) as { startedAt: number; timings: Timing[] };
    } catch {
      // An installed command does not require checkout preparation metadata.
    }
  }
  return { startedAt: Date.now(), timings: [] as Timing[] };
}

function reportedEndpoint(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    // The Lifecycle check reports the failing configuration.
  }
}

function reportedHost(value?: string): string | undefined {
  if (value && (/^[a-zA-Z0-9._-]+$/.test(value) || isIP(value))) return value;
}

function installNextStep(command: LocalCommand, mode?: 'existing' | 'local'): string {
  if (command.command !== 'setup') return 'Run your Harness with the same environment.';
  return mode === 'local'
    ? 'Run your Harness with the same environment, or repeat the probe with anyswarm doctor --smoke.'
    : 'Run your Harness with the same environment, or check the existing service with anyswarm doctor --mode existing --smoke.';
}

const phaseLabels: Record<string, string> = {
  host: 'Check local Docker',
  'provider-start': 'Prepare local OpenSandbox (may pull images)',
  provider: 'Check host to Lifecycle and authentication',
  worker: 'Prepare Worker image',
  smoke: 'Start Worker and check Bridge, controlled Gateway, files and deletion',
};

type BackendProbe = {
  selection: LocalExecutorSelection;
} & ({ version: string } | { error: string });

async function probeBackend(selection: LocalExecutorSelection, signal: AbortSignal): Promise<BackendProbe> {
  try {
    return { selection, version: await checkLocalExecutor(selection, signal) };
  } catch (error) {
    signal.throwIfAborted();
    if ((error as { code?: string }).code !== 'LOCAL_EXECUTOR_UNAVAILABLE') throw error;
    return { selection, error: (error as Error).message };
  }
}

async function backendOnPath(kind: LocalExecutorSelection['kind'], version: string | undefined, signal: AbortSignal) {
  let firstFailure: BackendProbe | undefined;
  let available: BackendProbe | undefined;
  await findExecutorEntry(kind, async entry => {
    const candidate = await probeBackend({ kind, entry, version }, signal);
    if ('version' in candidate) {
      available = candidate;
      return true;
    }
    firstFailure ??= candidate;
    return false;
  });
  return available ?? firstFailure;
}

async function chooseBackend(
  command: LocalCommand, saved: LocalExecutorSelection | undefined, configured: ExecutorSelection | undefined, signal: AbortSignal,
): Promise<BackendProbe | { issue: string; ambiguous?: boolean }> {
  const explicit = command.command === 'setup' ? command.backend : undefined;
  const driver = explicit || configured === undefined ? undefined : selectExecutorDriver(configured);
  const preferred = explicit ?? driver?.kind ?? saved?.kind;
  const version = explicit && command.command === 'setup' ? command.backendVersion : driver?.version;
  if (command.command === 'setup' && command.backendPath && explicit) {
    return probeBackend({ kind: explicit, entry: resolve(command.backendPath), version }, signal);
  }
  if (preferred === 'pi' || preferred === 'codex') {
    if (saved?.kind === preferred && !explicit) return probeBackend({ ...saved, version: version ?? saved.version }, signal);
    if (saved?.kind === preferred && version !== undefined) {
      const candidate = await probeBackend({ ...saved, version }, signal);
      if ('version' in candidate) return candidate;
    }
    return await backendOnPath(preferred, version, signal) ??
      { issue: `Could not find the selected ${preferred} executable on PATH.` };
  }

  const detected = await Promise.all((['pi', 'codex'] as const).map(kind => backendOnPath(kind, undefined, signal)));
  const compatible = detected.filter(candidate => candidate !== undefined && 'version' in candidate);
  if (compatible.length === 0) {
    const errors = detected.filter(candidate => candidate !== undefined && 'error' in candidate).map(candidate => candidate.error);
    return { issue: errors.length ? errors.join(' ') : 'Neither Pi nor Codex was found on PATH.' };
  }
  if (compatible.length === 1) return compatible[0]!;
  const selectBackend = { issue: 'Both Pi and Codex have compatible installations. Choose a backend to use.', ambiguous: true };
  if (command.command !== 'setup' || !stdin.isTTY || !stderr.isTTY) return selectBackend;
  const input = createInterface({ input: stdin, output: stderr });
  try {
    for (const { selection, version } of compatible) {
      stderr.write(`${selection.kind} ${version} (${selection.entry}) is compatible.\n`);
    }
    const answer = (await input.question('Select a local backend [pi, codex] (pi): ', { signal })).trim() || 'pi';
    return compatible.find(candidate => candidate.selection.kind === answer) ?? selectBackend;
  } finally {
    input.close();
  }
}

export async function runLocalCommand(command: LocalCommand, signal: AbortSignal, progress?: (message: string) => void) {
  const { startedAt, timings } = bootstrapTimings();
  const checks: DiagnosticCheck[] = [];
  const report: {
    command: LocalCommand['command'];
    ok: boolean;
    mode?: 'existing' | 'local';
    lifecycleSource?: string;
    connection?: {
      lifecycleBaseUrl?: string;
      advertiseHost?: string;
      callbackOrigin?: string;
      image: string;
      imageId?: string;
      sources: { lifecycleBaseUrl: string; advertiseHost?: string; image: string };
      resolveWith: 'resolveSandboxConnection';
    };
    infrastructure: 'failed' | 'preflight-passed' | 'ready';
    model?: Model;
    modelUpstreamVerification: 'not-verified';
    configuration?: {
      executor: { id: string; version?: string; entry?: string; compatibleVersions?: readonly string[] };
      image: string;
      filePolicy: ResolvedFilePolicy;
    };
    checks: DiagnosticCheck[];
    tooling?: DiagnosticCheck[];
    timings: Timing[];
    elapsedMs: number;
    interrupted: boolean;
    worker?: NonNullable<Awaited<ReturnType<typeof prepareWorkerImage>>['image']> & { source: 'cache' | 'build' | 'pull' };
    provider?: { id: string; created: boolean; images: Provider['images'] };
    providerCleanup?: Awaited<ReturnType<Provider['cleanup']>>;
    smoke?: Smoke;
  } = {
    command: command.command, ok: false, infrastructure: 'failed',
    checks, timings, elapsedMs: 0, interrupted: false, modelUpstreamVerification: 'not-verified',
  };
  async function timed<T>(id: string, action: () => Promise<T>) {
    signal.throwIfAborted();
    const label = phaseLabels[id];
    progress?.(label + '…');
    const start = performance.now();
    const heartbeat = progress && setInterval(() => {
      progress(`${label} (still running after ${Math.floor((performance.now() - start) / 1000)} s)`);
    }, 30_000);
    try {
      return await action();
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      const elapsedMs = Math.round(performance.now() - start);
      timings.push({ id, elapsedMs });
      progress?.(`${label} (${elapsedMs} ms)`);
    }
  }

  let provider: Provider | undefined;
  let rootlessDocker = false;
  let stage = 'config';
  progress?.('Detect host system and AnySwarm configuration…');
  try {
    checks.push(...checkSetupHost());
    report.tooling = await checkHostTools(signal);
    const config = command.configPath
      ? await loadAnySwarmConfig(command.configPath) as ProjectConfig : undefined;
    const configured = (config?.executor ?? process.env.ANYSWARM_EXECUTOR) as ExecutorSelection | undefined;
    let executor = command.command === 'setup' && command.backend
      ? { kind: command.backend, version: command.backendVersion } : configured;
    const install = command.command === 'setup';
    let localExecutor: LocalExecutorSelection | undefined;
    let driver;
    try { driver = selectExecutorDriver(executor); }
    catch {
      checks.push({ id: 'config.executor', ok: false, detail: 'Select a configured executor.' });
      return report;
    }
    stage = 'connection';
    const configuredPublicUrl = config?.connection?.publicUrl ?? config?.connection?.bridge?.publicUrl ?? config?.connection?.modelGateway?.publicUrl;
    const environment = await resolveLocalEnvironment({
      ...config?.sandbox,
      ...(command.command === 'setup' && command.endpoint ? { endpoint: command.endpoint, lifecycleBaseUrl: undefined } : {}),
      publicUrl: command.command === 'setup' ? command.publicUrl ?? configuredPublicUrl : configuredPublicUrl,
      image: config?.image,
      advertiseHost: config?.connection?.advertiseHost ?? config?.connection?.modelGateway?.advertiseHost,
    });
    stage = 'config';
    const hostname = new URL(environment.lifecycleBaseUrl).hostname;
    const loopback = hostname === 'localhost' || hostname === '[::1]' || hostname.startsWith('127.') && isIP(hostname) === 4;
    const reuseExisting = loopback && (environment.management === 'existing' ||
      (!install && environment.mode === 'existing'));
    const mode = command.mode ?? (reuseExisting ? 'existing' : 'local');
    const smoke = install ? mode === 'local' : command.smoke;
    report.mode = mode;
    report.lifecycleSource = environment.endpointSource;
    if (mode === 'local' && (!loopback || !loopbackLifecycle(environment.lifecycleBaseUrl))) {
      checks.push({ id: 'config.lifecycle', ok: false, detail: 'The selected Lifecycle configuration is outside the managed local HTTP loopback profile.',
        remedy: environment.endpointSource === 'saved'
          ? 'Use --mode existing to check the saved service, or run anyswarm setup --mode local --endpoint http://127.0.0.1:8080 to replace it after a successful local probe.'
          : 'For local setup, remove the Lifecycle URL override or set it to http://127.0.0.1:8080. Use --mode existing only to connect to a service you explicitly select.' });
      return report;
    }
    if (mode === 'existing' && environment.endpointSource === 'default') {
      checks.push({ id: 'config.lifecycle', ok: false, detail: 'No existing Lifecycle service was configured.',
        remedy: 'Run anyswarm setup for local OpenSandbox, or configure the existing Lifecycle URL and credentials explicitly.' });
      return report;
    }
    if (command.command === 'setup' && command.backend && mode !== 'local') {
      checks.push({ id: 'config.executor', ok: false, detail: 'Installation selection requires --mode local with a local Docker engine.',
        remedy: 'For an existing deployment, use its prepared Worker image.' });
      return report;
    }
    if (command.command === 'setup' && environment.image && (command.backendPath || command.backendVersion)) {
      checks.push({ id: 'config.executor', ok: false, detail: 'An installation path or version pin requires a locally built Worker.',
        remedy: 'Remove the configured Worker image to select an installation, or pin the version in the project executor configuration.' });
      return report;
    }
    if (smoke && mode === 'existing' && !environment.image && !driver.adapter) {
      checks.push({ id: 'config.worker', ok: false, detail: 'An existing service requires an explicitly prepared Worker image.',
        remedy: 'Set ANYSWARM_WORKER_IMAGE to the image provided by the operator.' });
      return report;
    }
    let localVersion: string | undefined;
    if (mode === 'local' && !environment.image && !driver.adapter) {
      progress?.('Detect an installed Pi or Codex executable…');
      const detected = await chooseBackend(command, environment.localExecutor, configured, signal);
      if ('issue' in detected) {
        const remedy = detected.ambiguous
          ? 'Run anyswarm setup --backend pi or anyswarm setup --backend codex.'
          : 'For Pi, run npm install -g @earendil-works/pi-coding-agent, then run anyswarm setup --backend pi. For Codex, run npm install -g @openai/codex, then run anyswarm setup --backend codex.';
        checks.push({ id: 'config.executor', ok: false, detail: detected.issue, remedy });
      } else {
        localExecutor = detected.selection;
        executor = { kind: localExecutor.kind, version: localExecutor.version };
        driver = selectExecutorDriver(executor);
        if ('error' in detected) {
          checks.push({ id: 'config.executor', ok: false, detail: detected.error,
            remedy: 'Restore the saved executable or select a supported installation with anyswarm setup --backend pi or anyswarm setup --backend codex.' });
        } else {
          localVersion = detected.version;
          const detail = `Detected ${localExecutor.kind} ${localVersion} at ${localExecutor.entry}.`;
          checks.push({ id: 'config.executor', ok: true, detail });
          progress?.(detail);
        }
      }
    }
    const modelUrl = process.env.ANYSWARM_MODEL_URL || process.env.ANYSWARM_SUBAGENTS_MODEL_URL;
    const modelId = process.env.ANYSWARM_MODEL_ID || process.env.ANYSWARM_SUBAGENTS_MODEL_ID;
    if (!config && modelUrl && (modelId || driver.kind !== 'codex')) {
      const route = {
        provider: process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_SUBAGENTS_MODEL_PROVIDER ?? 'openai',
        model: modelId || 'gpt-5.4', protocol: process.env.ANYSWARM_MODEL_PROTOCOL,
        upstream: { url: modelUrl, headers: {} },
      };
      try {
        snapshotModel(route as Parameters<typeof snapshotModel>[0], driver.kind);
        report.model = { configuration: 'complete', verification: 'not-verified' };
      } catch {
        report.model = { configuration: 'invalid', verification: 'not-verified' };
      }
    } else {
      report.model = config ? modelState(config, driver.kind) : { configuration: 'missing', verification: 'not-verified' };
    }
    if (report.model.configuration === 'missing') {
      report.model.remedy = config ? 'Set an upstream endpoint for each active model route in the trusted configuration.'
        : 'Before running the Quickstart Harness, set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID. Set ANYSWARM_MODEL_TOKEN if the endpoint requires authentication.';
    }
    if (report.model?.configuration === 'invalid') checks.push({
      id: 'config.models', ok: false, detail: 'An active model alias, capability declaration or protocol endpoint is invalid for the selected executor.',
      remedy: 'Use a supported executor and protocol combination, and configure an HTTP(S) endpoint without embedded credentials for each active model alias.',
    });
    if (config && report.model.configuration !== 'invalid') {
      const { lifecycleBaseUrl, apiKey, endpointHost } = environment;
      checks.push(checkProjectRuntime({
        ...config, executor, connection: { ...config.connection, publicUrl: environment.publicUrl,
          advertiseHost: environment.advertiseHost },
      }, { ...config.sandbox, endpoint: undefined, lifecycleBaseUrl, apiKey, endpointHost }));
    }
    report.configuration = {
      executor: { id: driver.kind, version: localVersion ?? driver.version, entry: localExecutor?.entry,
        compatibleVersions: driver.adapter?.compatibleVersions },
      image: environment.image ?? workerImageFor(executor),
      filePolicy: resolveFilePolicy(config?.filePolicy),
    };
    const publicUrl = environment.publicUrl;
    report.connection = {
      lifecycleBaseUrl: reportedEndpoint(environment.lifecycleBaseUrl),
      advertiseHost: reportedHost(environment.advertiseHost),
      callbackOrigin: publicUrl ? new URL(publicUrl).origin : undefined,
      image: report.configuration.image,
      sources: { ...environment.sources, image: environment.sources.image ?? 'executor-default' },
      ...(environment.preparedImage && mode === 'local' && !smoke ? { imageId: environment.preparedImage } : {}),
      resolveWith: 'resolveSandboxConnection',
    };
    stage = 'host';
    const darwin = process.platform === 'darwin';
    let advertiseHost = environment.advertiseHost;
    let advertiseHostDiscovery = environment.advertiseHostDiscovery;
    if (mode === 'local' && checks.find(check => check.id === 'host.platform')?.ok) {
      const docker = await timed('host', checkLocalDocker);
      checks.push(docker.diagnostic);
      rootlessDocker = docker.docker?.rootless ?? false;
      if (advertiseHost === undefined && docker.docker?.advertiseHost !== undefined) {
        advertiseHost = docker.docker.advertiseHost;
        report.connection.advertiseHost = reportedHost(advertiseHost);
        report.connection.sources.advertiseHost = 'docker-network';
      }
    }
    if (checks.some(check => !check.ok)) return report;
    let image = report.configuration.image;
    if (mode === 'local' && smoke) {
      stage = 'worker';
      const worker = await timed('worker', () => prepareWorkerImage({
        requestedImage: environment.image, executor, localExecutor, install, signal, progress,
      }));
      checks.push(...worker.checks);
      if (!worker.image || checks.some(check => !check.ok)) return report;
      report.worker = { ...worker.image, source: worker.source };
      image = worker.image.id;
      report.connection.imageId = image;
      report.connection.image = worker.image.reference;
      report.connection.sources.image = worker.source;
      report.configuration.image = worker.image.reference;
      if (!driver.adapter && (worker.image.executor === 'pi' || worker.image.executor === 'codex')) {
        executor = { kind: worker.image.executor, version: worker.image.version };
        report.configuration.executor.version = worker.image.version;
      }
      progress?.(`Worker image source: ${worker.source}`);
    }
    stage = 'provider';
    if (install && mode === 'local') {
      provider = await timed('provider-start', () => ensureLocalProvider(environment, { signal }));
      report.provider = { id: provider.id, created: provider.created, images: provider.images };
      progress?.(provider.created ? 'Started managed OpenSandbox' : 'Reused managed OpenSandbox');
    }
    const active = provider?.config ?? environment;
    checks.push(...await timed('provider', () => checkLocalProvider(active, { managed: mode === 'local' })));
    if (checks.some(check => !check.ok)) return report;

    report.infrastructure = 'preflight-passed';
    if (smoke) {
      stage = 'smoke';
      if (darwin && mode === 'local' && publicUrl === undefined &&
          (advertiseHost === undefined || advertiseHostDiscovery === 'docker-network')) {
        const discovered = await discoverMacCallback(image, signal);
        if (!install && discovered !== advertiseHost) {
          checks.push({ id: 'config.callback', ok: false, detail: 'The saved Runtime callback needs to be refreshed.',
            remedy: 'Run anyswarm setup to save and verify the current Docker callback.' });
          report.infrastructure = 'failed';
          return report;
        }
        advertiseHost = discovered;
        advertiseHostDiscovery = 'docker-network';
        report.connection.advertiseHost = advertiseHost;
        report.connection.sources.advertiseHost = 'docker-network';
      }
      report.smoke = await timed('smoke', () => runLocalSmoke({
        ...active, image, sandbox: config?.sandbox, connection: {
          ...config?.connection, publicUrl: environment.publicUrl,
        },
        advertiseHost, executor, signal, filePolicy: config?.filePolicy,
        modelConfig: config?.models?.[config.rootModel ?? config.model ?? 'default'],
        modelProtocol: modelClientProtocol(config?.models?.[config.rootModel ?? config.model ?? 'default']?.protocol),
      }));
      if (!report.smoke.ok) {
        report.infrastructure = 'failed';
        return report;
      }
      report.infrastructure = 'ready';
    }
    signal.throwIfAborted();
    if (install) {
      await saveSandboxConnection({ ...active, publicUrl: environment.publicUrl,
        advertiseHost, advertiseHostDiscovery, image: environment.image, localExecutor,
        management: mode, providerId: provider?.id, preparedImage: report.worker?.id,
        egressMode: mode === 'local' ? 'dns+nft' : environment.egressMode });
      checks.push({ id: 'connection.saved', ok: true, detail: 'OpenSandbox connection saved in the owner-only user configuration.' });
    }
    report.ok = true;
  } catch (error) {
    // Configuration imports and provider/npm errors can contain credentials.
    const failure: Record<string, [string, string]> = {
      config: ['Could not load the project configuration.', 'Check the trusted config.js and adjacent .env file.'],
      connection: ['Could not resolve the OpenSandbox connection.', 'Check the Lifecycle endpoint and Runtime callback settings.'],
      host: ['Could not complete the host capability checks.', 'Check the installation diagnostics for the selected setup mode.'],
      worker: ['Could not prepare the compatible Worker image.', 'Check local Docker and the configured Worker image.'],
      provider: ['Could not prepare or verify a compatible OpenSandbox provider.', 'Run anyswarm doctor to check lifecycle authentication. Ensure the requested endpoint or local port is available.'],
      smoke: ['Could not complete the infrastructure probe.', 'Check the local OpenSandbox service, Worker image and host network.'],
    };
    let [detail, remedy] = failure[stage];
    let checkId = stage;
    const code = (error as { code?: string })?.code;
    if (code === 'HOST_NETWORK_DISCOVERY_FAILED' && stage === 'connection') {
      checkId = 'host.network-discovery';
      detail = 'Could not inspect host network interfaces for the Sandbox callback address.';
      remedy = 'Set ANYSWARM_ADVERTISE_HOST or ANYSWARM_RUNTIME_PUBLIC_URL to an address reachable from the Sandbox, then rerun the command.';
    } else if (code === 'DOCKER_CALLBACK_UNAVAILABLE') {
      detail = 'The Docker container could not resolve a unique Mac callback IPv4 address.';
      remedy = 'Check host.docker.internal from the selected local engine, or configure a Runtime publicUrl reachable from the Sandbox.';
    } else if (stage === 'provider' && ['PROVIDER_EXECD_PULL_FAILED', 'PROVIDER_SERVER_PULL_FAILED', 'PROVIDER_EGRESS_PULL_FAILED'].includes(code ?? '')) {
      const execd = code === 'PROVIDER_EXECD_PULL_FAILED';
      const egress = code === 'PROVIDER_EGRESS_PULL_FAILED';
      detail = `Docker could not pull the pinned OpenSandbox ${execd ? 'Execd' : egress ? 'egress' : 'server'} image.`;
      remedy = `Check registry access from the selected Docker daemon, then retry:\n  docker pull ${execd ? localExecdImage : egress ? localEgressImage : localProviderImage}\n` +
        'Rerun the same anyswarm setup command after the image is available, or configure a reachable OpenSandbox service.';
    } else if (stage === 'provider' && code === 'PROVIDER_PORT_IN_USE') {
      detail = `The local Lifecycle port for ${report.connection?.lifecycleBaseUrl ?? 'this connection'} is already occupied.`;
      remedy = 'Set ANYSWARM_LIFECYCLE_URL to a free loopback port and rerun local setup, or use existing mode for a service you operate.';
    } else if (stage === 'provider' && code === 'PROVIDER_NAME_IN_USE') {
      detail = `The named Docker container for ${report.connection?.lifecycleBaseUrl ?? 'this connection'} is managed elsewhere.`;
      remedy = 'Select a free loopback port for a managed service, or use --mode existing with the correct endpoint and key.';
    } else if (stage === 'provider' && code === 'PROVIDER_AUTHENTICATION') {
      detail = `Lifecycle authentication failed for ${report.connection?.lifecycleBaseUrl ?? 'the managed service'}.`;
      remedy = 'Check the configured Lifecycle API key and the key belonging to this service.';
    } else if (stage === 'provider' && ['PROVIDER_START_TIMEOUT', 'PROVIDER_RESTART_FAILED'].includes(code ?? '')) {
      detail = `The managed OpenSandbox did not start at ${report.connection?.lifecycleBaseUrl ?? 'its configured address'}.`;
      remedy = 'Check the managed Docker container status and logs, then rerun setup.';
    } else if (stage === 'provider' && rootlessDocker) {
      remedy = 'Verify that the selected rootless Docker context can start containers and expose the Lifecycle address. Check delegated CPU and memory controllers before retrying.';
    }
    if (!signal.aborted) checks.push({ id: checkId, ok: false, detail, remedy });
    // A provider deployment can fail before returning its ownership handle.
    if (stage === 'provider' && error && typeof error === 'object' && 'cleanup' in error && error.cleanup && typeof error.cleanup === 'object' &&
        'id' in error.cleanup && typeof error.cleanup.id === 'string' && 'status' in error.cleanup &&
        (error.cleanup.status === 'complete' || error.cleanup.status === 'pending')) {
      report.providerCleanup = { id: error.cleanup.id, status: error.cleanup.status };
    }
  } finally {
    report.interrupted = signal.aborted;
    if (report.interrupted) {
      report.ok = false;
      checks.push({ id: 'interrupted', ok: false, detail: 'The operation was interrupted.', remedy: 'Rerun after resolving any pending cleanup.' });
    }
    if (provider) {
      try {
        if (report.ok || report.smoke?.cleanup === 'pending') await provider.retain();
        else report.providerCleanup = await provider.cleanup();
      } catch {
        report.providerCleanup = { id: provider.id, status: 'pending' };
        report.ok = false;
      }
    }
    report.elapsedMs = Date.now() - startedAt;
    for (const check of checks.filter(check => !check.ok)) {
      progress?.([check.id, check.detail, check.remedy].filter(Boolean).join(' '));
    }
    if (report.smoke) {
      for (const check of report.smoke.checks) progress?.(`${check.id} ${check.status}: ${check.message}`);
      if (report.smoke.outputDir) progress?.(`Probe evidence: ${report.smoke.outputDir}`);
      progress?.('Controlled smoke completed. The configured model upstream was not contacted.');
    }
    for (const tool of report.tooling?.filter(check => !check.ok) ?? []) {
      progress?.([tool.detail, tool.remedy].filter(Boolean).join(' '));
    }
    if (report.model?.remedy) progress?.(report.model.remedy);
    if (report.ok) progress?.(installNextStep(command, report.mode));
  }
  return report;
}
