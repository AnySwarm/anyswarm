import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type { ExecutionEnvironment } from '../contracts/session.js';
import { requireValue } from './common.js';
import { remoteEnvironment, type RemoteEnvironmentOptions, type RemoteResource } from './remote.js';

const exec = promisify(execFile);
export interface DockerEnvironmentOptions extends RemoteEnvironmentOptions {
  image: string;
  /** Existing isolated Docker network. No host network or host mounts are accepted. */
  network?: string;
  docker?: string;
  relayCommand?: readonly string[];
  port?: number;
  resources?: { cpus?: number; memory?: string; pidsLimit?: number };
}

type Inspect = { Id: string; Config: { Labels?: Record<string, string> }; State: { Running: boolean }; NetworkSettings: { Networks: Record<string, { IPAddress: string }> } };

/** One isolated container per member, with a persistent private project for its activations. */
export function dockerEnvironment(options: DockerEnvironmentOptions): ExecutionEnvironment {
  requireValue(typeof options.image === 'string' && options.image.length > 0 && !options.image.startsWith('-') && !options.image.includes('\0'));
  const binary = options.docker ?? '/usr/bin/docker';
  requireValue(isAbsolute(binary));
  const network = options.network ?? 'anyswarm-env-' + createHash('sha256').update(options.root).digest('hex').slice(0, 24);
  requireValue(network !== 'host' && !network.startsWith('container:') && /^[A-Za-z0-9_.-]+$/.test(network));
  const port = options.port ?? 49321;
  requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
  const command = options.relayCommand ?? ['/usr/bin/node', '/opt/anyswarm/dist/src/environments/relay.js'];
  requireValue(command.length > 0 && command.every(value => typeof value === 'string' && !value.includes('\0')));
  const cpus = options.resources?.cpus ?? 2;
  const memory = options.resources?.memory ?? '4g';
  const pids = options.resources?.pidsLimit ?? 256;
  requireValue(Number.isFinite(cpus) && cpus > 0 && cpus <= 256 && /^[1-9][0-9]*[bkmgBKMG]?$/.test(memory) && Number.isSafeInteger(pids) && pids >= 16 && pids <= 65536);
  const docker = async (args: readonly string[], signal?: AbortSignal) => (await exec(binary, [...args], { encoding: 'utf8', signal, timeout: 30000, maxBuffer: 1024 * 1024 })).stdout.trim();
  let networkFlight: Promise<void> | undefined;
  const ensureNetwork = async () => {
    let value;
    try { value = JSON.parse(await docker(['network', 'inspect', network]))[0]; }
    catch {
      requireValue(!options.network, 'UNAVAILABLE');
      await docker(['network', 'create', '--internal', '--label', 'anyswarm.environment.network=' + network, network]);
      value = JSON.parse(await docker(['network', 'inspect', network]))[0];
    }
    requireValue(value?.Internal === true, 'DENIED');
  };
  const prepareNetwork = async () => {
    networkFlight ??= ensureNetwork().finally(() => { networkFlight = undefined; });
    await networkFlight;
  };
  const clearNetwork = async () => {
    if (options.network) return;
    let value;
    try { value = JSON.parse(await docker(['network', 'inspect', network]))[0]; }
    catch (error) {
      if (String((error as { stderr?: string }).stderr ?? '').toLowerCase().includes('no such')) return;
      throw error;
    }
    if (!Object.keys(value.Containers ?? {}).length && value.Labels?.['anyswarm.environment.network'] === network) await docker(['network', 'rm', network]);
  };
  const inspect = async (id: string): Promise<Inspect | undefined> => {
    requireValue(/^[a-f0-9]{12,64}$/.test(id));
    try { return JSON.parse(await docker(['inspect', id]))[0] as Inspect; }
    catch (error) {
      if (String((error as { stderr?: string }).stderr ?? '').toLowerCase().includes('no such')) return undefined;
      throw error;
    }
  };
  const resource = (value: Inspect, pending = false): RemoteResource => {
    const address = value.NetworkSettings.Networks[network]?.IPAddress;
    if (pending && !address) return { id: value.Id, url: 'http://127.0.0.1:0' };
    requireValue(typeof address === 'string' && /^[0-9.]+$/.test(address), 'CONFLICT');
    return { id: value.Id, url: 'http://' + address + ':' + port };
  };
  return remoteEnvironment(options, {
    kind: 'docker-environment-v1',
    configuration: createHash('sha256').update(JSON.stringify([binary, options.image, network, command, port, cpus, memory, pids])).digest('hex'),
    async create(identity, token, signal) {
      await prepareNetwork();
      // Container root owns only the relay. All actual native commands run under UID 1000.
      const id = await docker(['create', '--pull=never', '--init', '--name', 'anyswarm-env-' + identity.slice(0, 24),
        '--label', 'anyswarm.environment=' + identity, '--network', network,
        '--read-only', '--tmpfs', '/workspace:rw,exec,nosuid,nodev,mode=0755,size=2147483648',
        '--tmpfs', '/var/lib/anyswarm:rw,nosuid,nodev,mode=0700,size=268435456', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,mode=1777,size=536870912',
        '--cap-drop=ALL', '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=CHOWN', '--cap-add=KILL', '--cap-add=DAC_OVERRIDE', '--security-opt', 'no-new-privileges',
        '--pids-limit', String(pids), '--memory', memory, '--cpus', String(cpus), '--user', '0:0',
        '--env', 'ANYSWARM_ENV_TOKEN=' + token, '--env', 'ANYSWARM_ENV_PORT=' + port,
        '--entrypoint', command[0], options.image, ...command.slice(1)], signal);
      await docker(['start', id], signal);
      const value = await inspect(id);
      requireValue(value?.State.Running, 'UNAVAILABLE');
      return resource(value);
    },
    async find(identity) {
      const ids = await docker(['ps', '-aq', '--filter', 'label=anyswarm.environment=' + identity]);
      const values = await Promise.all(ids.split('\n').filter(Boolean).map(inspect));
      return values.filter((value): value is Inspect => !!value && value.Config.Labels?.['anyswarm.environment'] === identity).map(value => resource(value, true));
    },
    async verify(target, identity) {
      const value = await inspect(target.id);
      if (!value) return 'missing';
      if (value.Config.Labels?.['anyswarm.environment'] !== identity) return 'unknown';
      if (!value.State.Running) return 'owned';
      requireValue(resource(value).url === target.url, 'CONFLICT');
      return 'live';
    },
    async remove(target, identity) {
      const value = await inspect(target.id);
      if (!value) { await clearNetwork(); return 'released'; }
      if (value.Config.Labels?.['anyswarm.environment'] !== identity) return 'unknown';
      await docker(['rm', '--force', target.id]);
      if (await inspect(target.id)) return 'unknown';
      await clearNetwork();
      return 'released';
    },
  });
}
