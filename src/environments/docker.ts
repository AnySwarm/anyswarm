import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync } from 'node:fs';
import { directoryIdentity, disjoint, verifyWorkspace, type Workspace } from './workspace.js';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { ExecutionEnvironment } from '../contracts/session.js';
import { failure } from '../contracts/commands.js';
import { requireValue } from './common.js';
import {
  remoteEnvironment,
  type RemoteEnvironmentOptions,
  type RemoteResource,
  type ProjectMount,
} from './remote.js';

const exec = promisify(execFile);
export interface DockerEnvironmentOptions extends RemoteEnvironmentOptions {
  image: string;
  /** Opt into same-host Linux managed projects under this private root. */
  managedRoot?: string;
  /** Existing isolated Docker network. Host networking is forbidden. */
  network?: string;
  docker?: string;
  relayCommand?: readonly string[];
  port?: number;
  resources?: { cpus?: number; memory?: string; pidsLimit?: number };
}

type Inspect = {
  Mounts: { Type: string; Source: string; Destination: string; RW: boolean }[];
  Id: string;
  Config: { Labels?: Record<string, string> };
  State: {
    Running: boolean;
    Status: string;
    Paused: boolean;
    Restarting: boolean;
    Dead: boolean;
    Pid: number;
  };
  HostConfig: { RestartPolicy?: { Name?: string } };
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> };
};

/** One isolated container per member, with either private storage or a verified managed bind. */
export function dockerEnvironment(options: DockerEnvironmentOptions): ExecutionEnvironment {
  requireValue(
    typeof options.image === 'string' &&
      options.image.length > 0 &&
      !options.image.startsWith('-') &&
      !options.image.includes('\0'),
  );
  const binary = options.docker ?? '/usr/bin/docker';
  requireValue(isAbsolute(binary));
  const network =
    options.network ?? 'anyswarm-env-' + createHash('sha256').update(options.root).digest('hex').slice(0, 24);
  requireValue(network !== 'host' && !network.startsWith('container:') && /^[A-Za-z0-9_.-]+$/.test(network));
  const port = options.port ?? 49321;
  requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
  const command = options.relayCommand ?? ['/usr/bin/node', '/opt/anyswarm/dist/src/environments/relay.js'];
  requireValue(
    command.length > 0 && command.every(value => typeof value === 'string' && !value.includes('\0')),
  );
  const cpus = options.resources?.cpus ?? 2;
  const memory = options.resources?.memory ?? '4g';
  const pids = options.resources?.pidsLimit ?? 256;
  requireValue(
    Number.isFinite(cpus) &&
      cpus > 0 &&
      cpus <= 256 &&
      /^[1-9][0-9]*[bkmgBKMG]?$/.test(memory) &&
      Number.isSafeInteger(pids) &&
      pids >= 16 &&
      pids <= 65536,
  );
  const root = options.managedRoot;
  if (root !== undefined) {
    requireValue(
      isAbsolute(root) &&
        process.platform === 'linux' &&
        process.getuid?.() === 1000 &&
        process.getgid?.() === 1000,
      'DENIED',
    );
    disjoint(root, options.root);
    requireValue(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === 'default', 'DENIED');
    requireValue(
      !process.env.DOCKER_HOST || process.env.DOCKER_HOST === 'unix:///var/run/docker.sock',
      'DENIED',
    );
    requireValue(lstatSync('/var/run/docker.sock').isSocket(), 'DENIED');
  }
  const endpoint = root ? ['--host', 'unix:///var/run/docker.sock'] : [];
  const docker = async (args: readonly string[], signal?: AbortSignal) =>
    (
      await exec(binary, [...endpoint, ...args], {
        encoding: 'utf8',
        signal,
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      }).catch(error => {
        // Node's execFile errors include the full argv, including relay credentials.
        if (args[0] === 'create' || args[0] === 'image') throw failure('UNAVAILABLE');
        throw error;
      })
    ).stdout.trim();
  let networkFlight: Promise<void> | undefined;
  const ensureNetwork = async () => {
    let value;
    try {
      value = JSON.parse(await docker(['network', 'inspect', network]))[0];
    } catch {
      requireValue(!options.network, 'UNAVAILABLE');
      await docker([
        'network',
        'create',
        '--internal',
        '--label',
        'anyswarm.environment.network=' + network,
        network,
      ]);
      value = JSON.parse(await docker(['network', 'inspect', network]))[0];
    }
    requireValue(value?.Internal === true, 'DENIED');
  };
  let removing: Promise<void> | undefined;
  let creating = 0;
  const prepareNetwork = async () => {
    if (removing) await removing;
    networkFlight ??= ensureNetwork().finally(() => {
      networkFlight = undefined;
    });
    await networkFlight;
  };
  const clearNetwork = async () => {
    if (creating) return;
    removing ??= removeEmptyNetwork().finally(() => {
      removing = undefined;
    });
    await removing;
  };
  const removeEmptyNetwork = async () => {
    if (options.network) return;
    let value;
    try {
      value = JSON.parse(await docker(['network', 'inspect', network]))[0];
    } catch (error) {
      // A sibling can remove the last container and bridge while this
      // release is still confirming its container is gone. Only the named
      // network's absence is evidence, never a missing daemon socket.
      const message = String((error as { stderr?: string }).stderr ?? '')
        .trim()
        .replace(/^error(?: response from daemon)?: /i, '')
        .toLowerCase();
      if (message === 'no such network: ' + network || message === 'network ' + network + ' not found')
        return;
      throw error;
    }
    if (
      !Object.keys(value.Containers ?? {}).length &&
      value.Labels?.['anyswarm.environment.network'] === network
    )
      await docker(['network', 'rm', network]);
  };
  const inspect = async (id: string): Promise<Inspect | undefined> => {
    requireValue(/^[a-f0-9]{12,64}$/.test(id));
    try {
      return JSON.parse(await docker(['inspect', id]))[0] as Inspect;
    } catch (error) {
      if (
        String((error as { stderr?: string }).stderr ?? '')
          .toLowerCase()
          .includes('no such')
      )
        return undefined;
      throw error;
    }
  };
  const resource = (value: Inspect, pending = false): RemoteResource => {
    const address = value.NetworkSettings.Networks[network]?.IPAddress;
    if (pending && !address) return { id: value.Id, url: 'http://127.0.0.1:0' };
    requireValue(typeof address === 'string' && /^[0-9.]+$/.test(address), 'CONFLICT');
    return { id: value.Id, url: 'http://' + address + ':' + port };
  };
  function validate(project: ProjectMount) {
    const { directory, id, identity } = project;
    requireValue(
      root && /^[a-f0-9-]{36}$/.test(id) && project.mode === 'rw' && project.protocol === 'workspace-v1',
      'DENIED',
    );
    requireValue(directory === join(root, id, 'data') && !/[,"\n\r]/.test(directory), 'DENIED');
    directoryIdentity(root, true);
    directoryIdentity(join(root, id), true);
    requireValue(
      directoryIdentity(directory, true) === identity && lstatSync(directory).gid === 1000,
      'CONFLICT',
    );
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    const paths = readFileSync('/proc/self/mountinfo', 'utf8')
      .trim()
      .split('\n')
      .map(line =>
        line.split(' ')[4].replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8))),
      );
    requireValue(!paths.some(path => path === directory || path.startsWith(directory + '/')), 'DENIED');
  }
  async function mount(project: Workspace): Promise<ProjectMount> {
    requireValue(project.kind === 'managed', 'DENIED');
    const { identity } = verifyWorkspace(project);
    const binding: ProjectMount = {
      id: project.id,
      directory: project.directory,
      identity,
      mode: 'rw',
      protocol: 'workspace-v1',
    };
    validate(binding);
    for (const name of ['.git', '.ssh', '.aws', '.docker', '.env', '.npmrc', '.git-credentials']) {
      requireValue(!lstatSync(join(project.directory, name), { throwIfNoEntry: false }), 'DENIED');
    }
    const context = await exec(binary, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
      timeout: 5000,
    });
    requireValue(context.stdout.trim() === 'unix:///var/run/docker.sock', 'DENIED');
    await docker(['image', 'inspect', '--format', '{{.Id}}', options.image]);
    const info = JSON.parse(await docker(['info', '--format', '{{json .}}']));
    requireValue(
      info.OSType === 'linux' &&
        Array.isArray(info.SecurityOptions) &&
        !info.SecurityOptions.some((s: string) => /userns|rootless/.test(s)),
      'DENIED',
    );
    return binding;
  }
  function matches(value: Inspect, identity: string, project?: ProjectMount) {
    const labels = value.Config.Labels;
    if (labels?.['anyswarm.environment'] !== identity) return false;
    if (!project) return !labels['anyswarm.project'];
    validate(project);
    const [bind] = value.Mounts;
    return (
      labels['anyswarm.project'] === project.id &&
      value.Mounts.length === 1 &&
      bind.Type === 'bind' &&
      bind.Source === project.directory &&
      bind.Destination === '/project' &&
      bind.RW === true
    );
  }
  const exited = (value: Inspect) =>
    value.State.Status === 'exited' &&
    value.State.Running === false &&
    value.State.Paused === false &&
    value.State.Restarting === false &&
    value.State.Dead === false &&
    value.State.Pid === 0 &&
    value.HostConfig.RestartPolicy?.Name === 'no';
  return remoteEnvironment(options, {
    tracksCreate: true,
    kind: 'docker-environment-v1',
    ...(root && { mount }),
    configuration: createHash('sha256')
      .update(
        JSON.stringify([
          binary,
          options.image,
          network,
          command,
          port,
          cpus,
          memory,
          pids,
          ...(root ? [root] : []),
        ]),
      )
      .digest('hex'),
    async create(identity, token, signal, project, issue) {
      creating++;
      let submitted = false;
      try {
        await prepareNetwork();
        if (project) validate(project);
        // Container root owns only the relay. All actual native commands run under UID 1000.
        signal.throwIfAborted();
        issue!();
        submitted = true;
        const id = await docker(
          [
            'create',
            '--pull=never',
            '--init',
            '--name',
            'anyswarm-env-' + identity.slice(0, 24),
            '--label',
            'anyswarm.environment=' + identity,
            '--network',
            network,
            ...(project
              ? [
                  '--label',
                  'anyswarm.project=' + project.id,
                  '--env',
                  'ANYSWARM_PROJECT_ID=' + project.id,
                  '--mount',
                  'type=bind,source=' + project.directory + ',target=/project,bind-recursive=disabled',
                ]
              : []),
            '--read-only',
            '--tmpfs',
            '/workspace:rw,exec,nosuid,nodev,mode=0755,size=2147483648',
            '--tmpfs',
            '/var/lib/anyswarm:rw,nosuid,nodev,mode=0700,size=268435456',
            '--tmpfs',
            '/tmp:rw,exec,nosuid,nodev,mode=1777,size=536870912',
            '--cap-drop=ALL',
            '--cap-add=SETUID',
            '--cap-add=SETGID',
            '--cap-add=CHOWN',
            '--cap-add=KILL',
            '--cap-add=DAC_OVERRIDE',
            '--security-opt',
            'no-new-privileges',
            '--pids-limit',
            String(pids),
            '--memory',
            memory,
            '--cpus',
            String(cpus),
            '--user',
            '0:0',
            '--env',
            'ANYSWARM_ENV_TOKEN=' + token,
            '--env',
            'ANYSWARM_ENV_PORT=' + port,
            '--entrypoint',
            command[0],
            options.image,
            ...command.slice(1),
          ],
          // Once creation has been issued, keep its response for cleanup even
          // when the caller cancels. Never start a cancelled shared member.
          project ? undefined : signal,
        );
        if (project) {
          const created = await inspect(id);
          requireValue(created && created.Id === id && matches(created, identity, project), 'CONFLICT');
        }
        signal.throwIfAborted();
        await docker(['start', id], signal);
        const value = await inspect(id);
        requireValue(
          value?.State.Running && value.Id === id && matches(value, identity, project),
          'UNAVAILABLE',
        );
        return resource(value);
      } finally {
        creating--;
        if (!submitted && !options.network) await clearNetwork();
      }
    },
    async find(identity, project) {
      const ids = await docker(['ps', '-aq', '--filter', 'label=anyswarm.environment=' + identity]);
      const values = await Promise.all(ids.split('\n').filter(Boolean).map(inspect));
      for (const value of values) if (value) requireValue(matches(value, identity, project), 'CONFLICT');
      return values
        .filter(
          (value): value is Inspect => !!value && value.Config.Labels?.['anyswarm.environment'] === identity,
        )
        .map(value => resource(value, true));
    },
    async verify(target, identity, project) {
      const value = await inspect(target.id);
      if (!value) return 'missing';
      if (value.Id !== target.id || !matches(value, identity, project)) return 'unknown';
      if (exited(value)) return 'exited';
      if (value.State.Paused || value.State.Restarting || value.State.Dead) return 'unknown';
      if (!value.State.Running) return value.State.Status === 'created' ? 'owned' : 'unknown';
      requireValue(resource(value).url === target.url, 'CONFLICT');
      return 'live';
    },
    async remove(target, identity, project, requireExit) {
      const value = await inspect(target.id);
      if (!value) {
        await clearNetwork();
        return 'released';
      }
      if (value.Id !== target.id || !matches(value, identity, project)) return 'unknown';
      if (requireExit && !exited(value)) return 'unknown';
      if (value.State.Paused || value.State.Restarting || value.State.Dead) return 'unknown';
      // A restart between inspect and rm must not let a stale stop kill the new process.
      await docker(['rm', ...(requireExit ? [] : ['--force']), target.id]);
      if (await inspect(target.id)) return 'unknown';
      await clearNetwork();
      return 'released';
    },
  });
}
