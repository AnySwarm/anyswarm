import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection, isIP } from 'node:net';
import { homedir, platform, release } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SandboxApiException } from '@alibaba-group/opensandbox';
import { localDockerSocket } from '../src/core/sandbox/local-worker.js';
import { OpenSandboxSdk } from '../src/core/sandbox/opensandbox-sdk.js';
import { localApiKeyPath, loopbackLifecycle, resolveSandboxConnection, resolveSandboxConnectionWithSources } from '../src/core/sandbox/sandbox-connection.js';

const execute = promisify(execFile);
export const localProviderImage = 'opensandbox/server:release-1.2.1@sha256:07f9b39adb8cadf68357dd1b86367068210e960fc4cb50e11b75176387557ea7';
export const localExecdImage = 'opensandbox/execd:release-1.2.1@sha256:6b12d17844ac7167271488302c71934e47f76abb9ddab19ec8529bd1c1c56b23';
export const localEgressImage = 'opensandbox/egress:release-1.2.1@sha256:84b98d3b5989a87389c977f6433f8cd3c7998d03aa15aaae41ebcb15b7eb8000';
const darwin = platform() === 'darwin';
const nativeArchitecture = process.arch === 'x64' ? 'amd64' : process.arch;
const profileVersion = darwin ? 'anyswarm-local-darwin-sdk-v1' : 'anyswarm-local-linux-sdk-v3';
const providerStartupMs = 90_000;
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const root = sourceRoot.endsWith('/dist/') ? fileURLToPath(new URL('../../', import.meta.url)) : sourceRoot;

export interface LocalEnvironmentConfig {
  endpoint?: string;
  lifecycleBaseUrl: string;
  publicUrl?: string;
  egressMode?: 'dns+nft';
  useServerProxy?: boolean;
  endpointHost?: string;
  advertiseHost?: string;
  apiKey?: string;
  image?: string;
  providerId?: string;
}

export interface DiagnosticCheck {
  id: string;
  ok: boolean;
  detail: string;
  remedy?: string;
}

export interface ProviderCleanup {
  status: 'complete' | 'pending';
  id: string;
  retained?: boolean;
}

export interface LocalProviderHandle {
  config: LocalEnvironmentConfig;
  created: boolean;
  id: string;
  images: { server: string; execd: string; egress: string };
  retain(): Promise<void>;
  cleanup(): Promise<ProviderCleanup>;
}

async function run(command: string, args: string[], signal?: AbortSignal) {
  return (await execute(command, args, { encoding: 'utf8', timeout: command === 'docker' && args[0] === 'pull' ? 900_000 : 20_000, maxBuffer: 1024 * 1024, signal })).stdout.trim();
}

function check(id: string, ok: boolean, detail: string, remedy?: string): DiagnosticCheck {
  return { id, ok, detail, ...(!ok && remedy ? { remedy } : {}) };
}

export async function resolveLocalEnvironment(partial: Partial<LocalEnvironmentConfig> = {}, scope?: string) {
  const environment = resolveSandboxConnectionWithSources(partial, scope);
  return { ...environment, mode: environment.management ?? (environment.endpointSource === 'default' ? 'local' as const : 'existing' as const) };
}

export function resolveSubagentsEnvironment(config: Partial<LocalEnvironmentConfig> = {}) {
  return resolveLocalEnvironment(config, 'SUBAGENTS');
}

export function checkSetupHost(): DiagnosticCheck[] {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const os = platform();
  return [
    check('host.platform', os === 'linux' || os === 'darwin',
      `Host operating system ${os} ${release()} (${process.arch})`, 'Run this command on Linux or macOS.'),
    check('host.node', major > 22 || major === 22 && minor >= 19, `Node.js ${process.versions.node} (${process.execPath})`, 'Install Node.js 22.19 or newer.'),
  ];
}

export async function checkHostTools(signal: AbortSignal) {
  return Promise.all((['npm', 'git'] as const).map(async tool => {
    const id = `host.${tool}`;
    const remedy = tool === 'npm' ? 'Install Node.js with npm and use that installation on PATH.'
      : 'Install Git before running a project Harness that captures local files.';
    const options = { signal, timeout: 5_000 };
    let path: string | undefined;
    try {
      path = (await execute('/bin/sh', ['-c', 'command -v "$1"', 'anyswarm', tool], options)).stdout.trim();
      const version = (await execute(tool, ['--version'], options)).stdout.trim();
      return check(id, true, `${tool === 'git' ? version : 'npm ' + version} (${path})`);
    } catch {
      signal.throwIfAborted();
      const detail = path ? `Could not verify ${tool} at ${path}.` : `${tool} was not found on PATH.`;
      return check(id, false, detail, remedy);
    }
  }));
}

async function dockerInstallRemedy(): Promise<string> {
  const release = await readFile('/etc/os-release', 'utf8').catch(() => '');
  const id = /^ID="?([a-z0-9_-]+)/m.exec(release)?.[1];
  const like = /^ID_LIKE="?([^"\n]+)/m.exec(release)?.[1].split(' ') ?? [];
  const install = [id, ...like].find(entry => ['ubuntu', 'debian', 'fedora', 'arch', 'opensuse'].includes(entry ?? ''));
  const commands: Record<string, string> = {
    ubuntu: 'sudo apt-get update && sudo apt-get install -y docker.io',
    debian: 'sudo apt-get update && sudo apt-get install -y docker.io',
    fedora: 'sudo dnf install -y moby-engine',
    arch: 'sudo pacman -S docker',
    opensuse: 'sudo zypper install docker',
  };
  return (install ? `Run:\n  ${commands[install]} && sudo systemctl enable --now docker.service\n` :
    'Install Docker Engine for this distribution from https://docs.docker.com/engine/install/\n') +
    'Confirm docker info works as your login user, then rerun the same anyswarm setup command.';
}

export async function resolveLocalDocker() {
  const socket = await localDockerSocket();
  const info = JSON.parse(await run('docker', ['info', '--format', '{{json .}}']));
  if (info.OSType !== 'linux') {
    throw Object.assign(new Error('Local setup needs a Linux Docker Engine.'), { code: 'DOCKER_OS' });
  }
  if (darwin && ![nativeArchitecture, ...(nativeArchitecture === 'arm64' ? ['aarch64'] : ['x86_64'])].includes(info.Architecture)) {
    throw Object.assign(new Error('The Docker daemon does not match the native Mac architecture.'), { code: 'DOCKER_ARCHITECTURE' });
  }
  const bridge = darwin ? undefined : JSON.parse(await run('docker', ['network', 'inspect', 'bridge']).catch(() => '[]'))[0];
  const advertiseHost: string | undefined = bridge?.IPAM?.Config?.find((entry: { Gateway?: string }) => isIP(entry.Gateway ?? '') === 4)?.Gateway;
  return { socket, advertiseHost, rootless: info.SecurityOptions?.some((value: string) => value.includes('rootless')) === true,
    clientVersion: info.ClientInfo?.Version as string | undefined, context: info.ClientInfo?.Context as string | undefined,
    engineVersion: info.ServerVersion as string | undefined };
}

export async function checkLocalDocker() {
  try {
    const docker = await resolveLocalDocker();
    const version = /^(\d+)\.(\d+)\./.exec(docker.engineVersion ?? '');
    if (!darwin && docker.rootless && version &&
        (Number(version[1]) < 29 || (Number(version[1]) === 29 && Number(version[2]) < 5))) {
      return { diagnostic: check('host.docker-engine', false,
        `Rootless Docker Engine ${docker.engineVersion} cannot expose the local OpenSandbox host-network port to this host.`,
        'Use Docker Engine 29.5 or newer, a rootful local Docker context, or an existing OpenSandbox endpoint.') };
    }
    const engine = [`Linux Docker Engine`, docker.engineVersion, `(${docker.rootless ? 'rootless' : 'rootful'})`].filter(Boolean).join(' ');
    const client = docker.clientVersion ? `Docker CLI ${docker.clientVersion}` : '';
    const context = docker.context ? `context ${docker.context}` : '';
    return { docker, diagnostic: check('host.docker-engine', true, [engine, client, context].filter(Boolean).join(', ')) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'DOCKER_ARCHITECTURE') {
      return { diagnostic: check('host.docker-engine', false, 'The Docker daemon does not match the native Mac architecture.',
        'Select a native local Docker engine for this Mac and run docker info. AnySwarm does not fall back to emulation.') };
    }
    const { code, syscall, stderr = '' } = error as NodeJS.ErrnoException & { stderr?: string };
    const missing = code === 'ENOENT' && syscall === 'spawn docker';
    const contextRemedy = 'Run docker context show and docker info. If needed, run docker context ls and docker context use <local-context>. Check DOCKER_CONTEXT and DOCKER_HOST overrides.';
    if (code === 'LOCAL_WORKER_UNAVAILABLE') {
      return { diagnostic: check('host.docker-engine', false, 'The selected Docker context does not use a local Unix socket.', contextRemedy) };
    }
    if (code === 'DOCKER_OS') {
      return { diagnostic: check('host.docker-engine', false, 'The selected Docker daemon is not a Linux engine.', contextRemedy) };
    }
    if (code === 'EACCES' || code === 'EPERM' || /permission denied.*(?:socket|docker daemon)|(?:socket|docker daemon).*permission denied/i.test(stderr)) {
      return { diagnostic: check('host.docker-engine', false, 'Permission denied while accessing the local Docker engine.',
        'Ask the host administrator to grant socket access. Sign in again after any group change and run docker info as your login user.') };
    }
    let desktopRemedy = 'Install Docker Desktop for Mac (https://docs.docker.com/desktop/setup/install/mac-install/), open it, and wait for the engine to start.';
    if (darwin) {
      const app = 'Docker.app/Contents/Info.plist';
      const installed = await Promise.all(['/Applications', join(homedir(), 'Applications')]
        .map(directory => access(join(directory, app)).then(() => true, () => false)));
      if (installed.some(Boolean)) {
        desktopRemedy = 'Docker Desktop is installed. Open Docker Desktop or wait for its engine to finish starting, then check that its CLI is on PATH.';
      }
      desktopRemedy += ' If you already use another local Linux engine such as OrbStack, start that instead.';
    }
    if (missing) {
      return { diagnostic: check('host.docker-engine', false, 'The Docker CLI was not found on PATH.',
        darwin ? desktopRemedy + ' ' + contextRemedy : await dockerInstallRemedy()) };
    }
    const unavailable = code === 'ENOENT' || /cannot connect|connection refused|daemon running/i.test(stderr);
    const detail = unavailable ? 'The Docker CLI is installed, but the local daemon or its Unix socket is unavailable.'
      : 'Could not verify the selected local Docker engine.';
    return { diagnostic: check('host.docker-engine', false, detail,
      (darwin ? desktopRemedy : 'Start the local Docker engine, then verify access as your login user.') + ' ' + contextRemedy) };
  }
}

export async function discoverMacCallback(image: string, signal?: AbortSignal) {
  const output = await run('docker', ['run', '--rm', '--platform', `linux/${nativeArchitecture}`, '--entrypoint', 'getent', image, 'ahostsv4', 'host.docker.internal'], signal).catch(() => '');
  signal?.throwIfAborted();
  const addresses = [...new Set(output.split('\n').map(line => line.split(/\s+/, 1)[0])
    .filter(value => isIP(value) === 4 && value !== '0.0.0.0' && !value.startsWith('127.')))];
  if (addresses.length !== 1) throw Object.assign(new Error('Could not resolve the native Mac callback in Docker'), { code: 'DOCKER_CALLBACK_UNAVAILABLE' });
  return addresses[0];
}

interface ProviderInfo {
  Id: string;
  Image: string;
  Config: { Image: string; Cmd?: string[]; Env?: string[]; Labels?: Record<string, string> };
  State: { Running: boolean };
  HostConfig: { NetworkMode: string; Binds?: string[]; PortBindings?: Record<string, { HostIp: string; HostPort: string }[]> };
}

function lifecycleUrl(config: LocalEnvironmentConfig) {
  return loopbackLifecycle(config.lifecycleBaseUrl);
}

async function inspectProvider(config: LocalEnvironmentConfig, signal?: AbortSignal): Promise<ProviderInfo | undefined> {
  const url = lifecycleUrl(config);
  if (!url) return;
  const rows: ProviderInfo[] = JSON.parse(await run('docker', ['container', 'inspect', `anyswarm-opensandbox-${url.port || 80}`], signal)
    .catch(error => {
      if (/No such container|No such object/i.test(String(error.stderr))) return '[]';
      throw error;
    }));
  return rows[0];
}

async function ownedProvider(config: LocalEnvironmentConfig, provider: ProviderInfo) {
  const labels = provider.Config.Labels;
  const token = labels?.['org.anyswarm.setup.owner'];
  if (!token || !/^[a-f0-9-]{36}$/.test(token) || labels?.['org.anyswarm.setup.profile'] !== profileVersion ||
      (config.providerId && config.providerId !== provider.Id)) return false;
  const state = join(homedir(), '.cache/anyswarm/opensandbox', token);
  const port = String(lifecycleUrl(config)?.port || 80);
  const ports = provider.HostConfig?.PortBindings;
  const publication = ports?.[`${port}/tcp`];
  const networkMatches = darwin
    ? provider.HostConfig?.NetworkMode === 'bridge' && Object.keys(ports ?? {}).length === 1 &&
      publication?.length === 1 && publication[0].HostIp === '127.0.0.1' && publication[0].HostPort === port &&
      provider.HostConfig.Binds?.includes('/var/run/docker.sock:/var/run/docker.sock')
    : provider.HostConfig?.NetworkMode === 'host';
  if (labels['org.anyswarm.setup.state'] !== state || provider.Config.Image !== localProviderImage || !networkMatches ||
      !provider.HostConfig.Binds?.includes(`${join(state, 'config.toml')}:/config/config.toml:ro`) ||
      !provider.HostConfig.Binds.includes(`${join(state, 'data')}:/root/.opensandbox`)) return false;
  const privatePath = (path: string, directory: boolean) => lstat(path)
    .then(file => (directory ? file.isDirectory() : file.isFile()) && file.uid === process.getuid?.() && (file.mode & 0o077) === 0)
    .catch(() => false);
  return await privatePath(state, true) && await privatePath(join(state, 'config.toml'), false);
}

async function waitForProvider(config: LocalEnvironmentConfig, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(providerStartupMs);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    while (!budget.aborted) {
      const provider = await inspectProvider(config, budget);
      if (provider?.State.Running && await ownedProvider(config, provider)) {
        const health = await authenticatedHealth(config, budget);
        if (health === 'ready') return provider;
        if (health === 'denied') throw Object.assign(new Error('The managed OpenSandbox rejected the configured key'), { code: 'PROVIDER_AUTHENTICATION' });
      }
      await delay(500, undefined, { signal: budget });
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!deadline.aborted) throw error;
  }
  throw Object.assign(new Error(`OpenSandbox did not become healthy within ${providerStartupMs / 1000} seconds`), { code: 'PROVIDER_START_TIMEOUT' });
}

async function providerHealthy(config: LocalEnvironmentConfig, authenticated: boolean): Promise<boolean> {
  if (authenticated) return await authenticatedHealth(config) === 'ready';
  try {
    const url = new URL(config.lifecycleBaseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) return false;
    url.pathname = `${url.pathname.replace(/\/$/, '')}/sandboxes`;
    url.search = 'page=1&pageSize=1';
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    await response.body?.cancel();
    return response.status === 401 || response.status === 403;
  } catch {
    return false;
  }
}

async function authenticatedHealth(config: LocalEnvironmentConfig, budget?: AbortSignal) {
  try {
    const sdk = new OpenSandboxSdk({
      lifecycleBaseUrl: config.lifecycleBaseUrl, apiKey: config.apiKey, useServerProxy: config.useServerProxy ?? false,
      fetchImpl: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.any([
        ...(init?.signal ? [init.signal] : []), ...(budget ? [budget] : []), AbortSignal.timeout(5000),
      ]) }),
    });
    try {
      const result = await sdk.sandboxes.listSandboxes({ page: 1, pageSize: 1 });
      return Array.isArray(result.items) ? 'ready' : 'unreachable';
    } finally {
      await sdk.close();
    }
  } catch (error) {
    return error instanceof SandboxApiException && (error.statusCode === 401 || error.statusCode === 403) ? 'denied' : 'unreachable';
  }
}

export async function checkLocalProvider(config: LocalEnvironmentConfig, { requireAuth = true, managed = false } = {}): Promise<DiagnosticCheck[]> {
  const [healthy, denied] = await Promise.all([providerHealthy(config, true), requireAuth ? providerHealthy(config, false) : true]);
  return [
    check('provider.health', healthy, healthy ? 'OpenSandbox lifecycle listing is reachable with the configured credentials.' : 'OpenSandbox lifecycle listing failed.',
      managed ? 'Run anyswarm setup to start or restore the managed OpenSandbox service.'
        : 'Check ANYSWARM_LIFECYCLE_URL (or sandbox.lifecycleBaseUrl in --config), TLS trust, and the lifecycle API key. Rerun the same command.'),
    ...(requireAuth ? [check('provider.authentication', denied && !!config.apiKey,
      denied && config.apiKey ? 'Lifecycle rejects requests without the configured API key.' : 'Lifecycle authentication could not be confirmed.',
      managed ? 'Run anyswarm setup to check the managed service and its local credentials.'
        : 'Configure a lifecycle API key on OpenSandbox and pass it through trusted anyswarm configuration.')] : []),
  ];
}

async function withProviderLock<T>(config: LocalEnvironmentConfig, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const url = lifecycleUrl(config);
  if (!url) throw Object.assign(new Error('Local loopback OpenSandbox /v1 URL required'), { code: 'PROVIDER_CONFIGURATION_INVALID' });
  signal?.throwIfAborted();
  const directory = join(homedir(), '.cache/anyswarm/opensandbox');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const flags = darwin ? ['-k', '-t', '180'] : ['--exclusive', '--timeout', '180'];
  const child = spawn(darwin ? '/usr/bin/lockf' : 'flock', [...flags, join(directory, `port-${url.port || 80}.lock`),
    process.execPath, '-e', 'console.log("locked"); process.stdin.resume()'],
  { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  const cancel = () => child.kill('SIGTERM');
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    await new Promise<void>((resolveLock, reject) => {
      child.once('error', reject);
      child.once('exit', () => reject(Object.assign(new Error('Provider lock could not be acquired'), { code: 'PROVIDER_BUSY' })));
      child.stdout.once('data', () => resolveLock());
    });
    signal?.removeEventListener('abort', cancel);
    signal?.throwIfAborted();
    return await action();
  } finally {
    signal?.removeEventListener('abort', cancel);
    child.stdin.end();
  }
}

export async function ensureLocalProvider(config: LocalEnvironmentConfig, { signal }: { signal?: AbortSignal } = {}): Promise<LocalProviderHandle> {
  return withProviderLock(config, async () => {
    const handle = await ensureLocalProviderLocked(config, { signal });
    return { ...handle,
      retain: () => withProviderLock(config, handle.retain),
      cleanup: () => withProviderLock(config, handle.cleanup),
    };
  }, signal);
}

function localPortInUse(url: URL) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(url.port || 80), timeout: 1000 });
    const finish = (occupied: boolean) => { socket.destroy(); resolve(occupied); };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(true));
    socket.once('error', error => finish((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED'));
  });
}

async function prepareProviderImage(image: string, code: string, signal?: AbortSignal) {
  try {
    const architecture = await run('docker', ['image', 'inspect', ...(darwin ? ['--format', '{{.Os}}/{{.Architecture}}'] : []), image], signal);
    if (darwin && architecture !== `linux/${nativeArchitecture}`) throw new Error('Pinned image is not installed for the native architecture.');
  } catch {
    signal?.throwIfAborted();
    console.error(`anyswarm setup: pulling ${image}`);
    try {
      await run('docker', ['pull', ...(darwin ? ['--platform', `linux/${nativeArchitecture}`] : []), image], signal);
    } catch {
      signal?.throwIfAborted();
      throw Object.assign(new Error('Docker could not pull the pinned OpenSandbox image'), { code });
    }
  }
}

async function ensureLocalProviderLocked(config: LocalEnvironmentConfig, { signal }: { signal?: AbortSignal } = {}): Promise<LocalProviderHandle> {
  const url = lifecycleUrl(config);
  if (!url) throw Object.assign(new Error('Local loopback OpenSandbox /v1 URL required'), { code: 'PROVIDER_CONFIGURATION_INVALID' });
  signal?.throwIfAborted();
  const docker = await resolveLocalDocker();
  const socket = darwin ? '/var/run/docker.sock' : docker.socket;
  const activeConfig = (): LocalEnvironmentConfig => ({ ...config, egressMode: 'dns+nft', ...(darwin ? { useServerProxy: true } : {}) });
  const existing = await inspectProvider(config, signal);
  if (existing && !await ownedProvider(config, existing)) {
    throw Object.assign(new Error('A different container owns the local service name'), { code: 'PROVIDER_NAME_IN_USE' });
  }
  if (!existing && await localPortInUse(url)) {
    throw Object.assign(new Error('The local OpenSandbox port is already occupied'), { code: 'PROVIDER_PORT_IN_USE' });
  }
  if (!config.apiKey) {
    const filename = localApiKeyPath(url);
    if (existing) throw Object.assign(new Error('The key for the managed provider is missing'), { code: 'PROVIDER_AUTHENTICATION' });
    try { await writeFile(filename, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    config = { ...config, apiKey: resolveSandboxConnection({ lifecycleBaseUrl: config.lifecycleBaseUrl }, undefined, { discoverHost: false }).apiKey };
  }
  if (!config.apiKey) throw new Error('Could not load the owner-only OpenSandbox lifecycle key.');
  if (existing) {
    if (!existing.State.Running) {
      if (await localPortInUse(url)) {
        throw Object.assign(new Error('The local OpenSandbox port is already occupied'), { code: 'PROVIDER_PORT_IN_USE' });
      }
      await run('docker', ['start', existing.Id], signal).catch(() => {
        signal?.throwIfAborted();
        throw Object.assign(new Error('Could not start the existing managed provider'), { code: 'PROVIDER_RESTART_FAILED' });
      });
    } else {
      const health = await authenticatedHealth(config, signal);
      if (health !== 'ready') throw Object.assign(new Error('The running managed provider did not accept the Lifecycle connection'), {
        code: health === 'denied' ? 'PROVIDER_AUTHENTICATION' : 'PROVIDER_UNHEALTHY',
      });
    }
    const active = existing.State.Running ? existing : await waitForProvider(config, signal);
    await prepareProviderImage(localExecdImage, 'PROVIDER_EXECD_PULL_FAILED', signal);
    await prepareProviderImage(localEgressImage, 'PROVIDER_EGRESS_PULL_FAILED', signal);
    return reuse(active);
  }
  const token = randomUUID();
  const stateDir = join(homedir(), '.cache/anyswarm/opensandbox', token);
  const name = `anyswarm-opensandbox-${url.port || 80}`;
  const port = Number(url.port || 80);
  const recipe = (await readFile(join(root, 'deploy/opensandbox/config.toml'), 'utf8')).replace('port = 8080',
    `port = ${port}\napi_key = ${JSON.stringify(config.apiKey)}`).replace('host = "127.0.0.1"',
    darwin ? 'host = "0.0.0.0"' : 'host = "127.0.0.1"');
  try {
    await mkdir(join(stateDir, 'data'), { recursive: true, mode: 0o700 });
    await writeFile(join(stateDir, 'config.toml'), recipe, { mode: 0o600, flag: 'wx' });
  } catch {
    await rm(stateDir, { recursive: true, force: true }).catch(() => {});
    throw Object.assign(new Error('Could not prepare the local OpenSandbox configuration'), { code: 'PROVIDER_CONFIGURATION_WRITE_FAILED' });
  }
  let id = '';
  let created = false;
  let providerReady = false;
  const handle: LocalProviderHandle = { config, created: false, id: name, images: { server: '', execd: '', egress: '' },
    retain: async () => {
      const current: ProviderInfo = JSON.parse(await run('docker', ['inspect', name]))[0];
      if (current.Id !== id || current.Config.Labels?.['org.anyswarm.setup.owner'] !== token) throw new Error('Provider ownership changed');
      await writeFile(join(stateDir, 'adopted'), '', { mode: 0o600 });
    },
    cleanup: async () => {
      try {
        const current: ProviderInfo = JSON.parse(await run('docker', ['inspect', name]))[0];
        if (current.Config.Labels?.['org.anyswarm.setup.owner'] !== token) {
          await rm(stateDir, { recursive: true, force: true });
          return { status: 'complete', id: id || name };
        }
        if (await access(join(stateDir, 'adopted')).then(() => true, () => false)) return { status: 'complete', id: current.Id, retained: true };
        if (providerReady) {
          const headers: Record<string, string> = {};
          if (config.apiKey) headers['OPEN-SANDBOX-API-KEY'] = config.apiKey;
          const response = await fetch(`${config.lifecycleBaseUrl.replace(/\/$/, '')}/sandboxes?page=1&pageSize=1`,
            { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
          if (!response.ok) return { status: 'pending', id: current.Id };
          const list = await response.json() as { items?: unknown[] };
          if (!Array.isArray(list.items)) return { status: 'pending', id: current.Id };
          if (list.items.length) return { status: 'complete', id: current.Id, retained: true };
        }
        await run('docker', ['rm', '-f', current.Id]);
        const remaining = await run('docker', ['ps', '-a', '--no-trunc', '--filter', `id=${current.Id}`, '--format', '{{.ID}}']);
        if (remaining) return { status: 'pending', id: current.Id };
        await rm(stateDir, { recursive: true, force: true });
        return { status: 'complete', id: current.Id };
      } catch {
        const live = await run('docker', ['ps', '-a', '--no-trunc', '--filter', `label=org.anyswarm.setup.owner=${token}`, '--format', '{{.ID}}']).catch(() => 'unknown');
        if (live) return { status: 'pending', id: id || name };
        await rm(stateDir, { recursive: true, force: true }).catch(() => {});
        return { status: 'complete', id: id || name };
      }
    },
  };
  try {
    await prepareProviderImage(localExecdImage, 'PROVIDER_EXECD_PULL_FAILED', signal);
    await prepareProviderImage(localEgressImage, 'PROVIDER_EGRESS_PULL_FAILED', signal);
    await prepareProviderImage(localProviderImage, 'PROVIDER_SERVER_PULL_FAILED', signal);
    try {
      const network = darwin ? ['--platform', `linux/${nativeArchitecture}`, '--network', 'bridge', '--publish', `127.0.0.1:${port}:${port}`] : ['--network', 'host'];
      id = await run('docker', ['run', '-d', '--name', name, ...network, '--restart', 'unless-stopped', '--label', `org.anyswarm.setup.profile=${profileVersion}`, '--label', `org.anyswarm.setup.owner=${token}`, '--label', `org.anyswarm.setup.state=${stateDir}`, '-v', `${socket}:/var/run/docker.sock`, '-v', `${join(stateDir, 'config.toml')}:/config/config.toml:ro`, '-v', `${join(stateDir, 'data')}:/root/.opensandbox`, localProviderImage, '--config', '/config/config.toml'], signal);
      created = true;
    } catch {
      // Docker atomically reserves the name, allowing simultaneous setup calls to converge.
      const current: ProviderInfo | undefined = JSON.parse(await run('docker', ['inspect', name]).catch(() => '[]'))[0];
      if (current?.Config.Labels?.['org.anyswarm.setup.owner'] === token) { id = current.Id; created = true; }
      else if (current?.Config.Labels?.['org.anyswarm.setup.profile'] !== profileVersion) throw Object.assign(new Error('OpenSandbox startup failed or its service name is already occupied'), { code: 'PROVIDER_START_FAILED' });
    }
    const provider = await waitForProvider({ ...config, providerId: id || undefined }, signal);
    if (created) {
      providerReady = true;
      return { ...handle, config: activeConfig(), created: true, id, images: await imageIds(provider) };
    }
    await rm(stateDir, { recursive: true, force: true });
    return reuse(provider);
  } catch (error) {
    const cleanup = await handle.cleanup();
    throw Object.assign(new Error(signal?.aborted ? 'OpenSandbox preparation interrupted' : 'OpenSandbox preparation failed'), { code: signal?.aborted ? 'INTERRUPTED' : (error as { code?: string }).code ?? 'PROVIDER_START_FAILED', cleanup });
  }

  async function reuse(provider: ProviderInfo): Promise<LocalProviderHandle> {
    const path = provider.Config.Labels?.['org.anyswarm.setup.state'];
    if (provider.Config.Labels?.['org.anyswarm.setup.profile'] === profileVersion && path?.startsWith(join(homedir(), '.cache/anyswarm/opensandbox/'))) await writeFile(join(path, 'adopted'), '', { mode: 0o600 });
    return { config: activeConfig(), id: provider.Id, images: await imageIds(provider), created: false, retain: async () => {
      const current = await inspectProvider(config);
      if (current?.Id !== provider.Id) throw new Error('Provider identity changed');
    }, cleanup: async () => ({ status: 'complete', id: provider.Id, retained: true }) };
  }
}

async function imageIds(provider: ProviderInfo) {
  return { server: provider.Image, execd: await run('docker', ['image', 'inspect', '--format', '{{.Id}}', localExecdImage]).catch(() => 'unavailable'),
    egress: await run('docker', ['image', 'inspect', '--format', '{{.Id}}', localEgressImage]).catch(() => 'unavailable') };
}
