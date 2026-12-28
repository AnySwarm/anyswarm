import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Lease } from '@anyswarm/core/adapters';
import {
  dockerEnvironment, localWorktree, openSandboxEnvironment,
  type ExecutionEnvironment, type EnvironmentEvent, type SessionCommand,
} from '@anyswarm/core/sessions';
import type { EnvironmentName } from './campaign.js';
import { sha256 } from './route.js';

const execute = promisify(execFile);
const docker = async (...args: string[]) => (await execute('/usr/bin/docker', args, { timeout: 30000 })).stdout.trim();
const seedScript = `
set -eu
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_DATE=2000-01-01T00:00:00Z GIT_COMMITTER_DATE=2000-01-01T00:00:00Z
git init -q -b main --object-format=sha1
printf '.worktree/\\n' >.gitignore
printf 'initial\\n' >file.txt
git add file.txt .gitignore
git -c user.name=seed -c user.email=seed@example.invalid commit -qm initial
git rev-parse HEAD
`;

/** Use a new repository with intentionally dirty user state, never the operator's actual checkout. */
export async function disposableSeed(path: string) {
  await mkdir(path, { mode: 0o700 });
  const env = { PATH: '/usr/bin:/bin', HOME: path, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const run = async (command: string, ...args: string[]) => (await execute(command, args, { cwd: path, env })).stdout;
  const revision = (await run('/bin/sh', '-c', seedScript)).trim();
  await writeFile(join(path, 'file.txt'), 'staged\n');
  await run('git', 'add', 'file.txt');
  await writeFile(join(path, 'file.txt'), 'unstaged\n');
  await writeFile(join(path, 'untracked.txt'), 'original\n');
  const fingerprint = async () => sha256(JSON.stringify(await Promise.all([
    run('git', 'rev-parse', 'HEAD'), run('git', 'status', '--porcelain'),
    run('git', 'diff', '--cached', '--binary'), run('git', 'diff', '--binary'),
    run('git', 'worktree', 'list', '--porcelain'), run('git', 'show-ref'),
    readFile(join(path, 'untracked.txt'), 'utf8'),
  ])));
  const before = await fingerprint();
  return { path, revision, before, unchanged: async () => before === await fingerprint() };
}

export async function commandLines(
  environment: ExecutionEnvironment, lease: Lease, command: SessionCommand, signal: AbortSignal, input = '',
) {
  const lines: string[] = [];
  const status = await environment.execute(lease, command, {
    signal, input, async onLine(line) { lines.push(line); return undefined; },
  });
  if (status !== 'settled') throw Error('Environment command did not settle (' + status + ')');
  return lines;
}

export async function preparePair(env: ExecutionEnvironment, lease: Lease, signal: AbortSignal, local: boolean) {
  const init = local ? '' : `
project=$PWD
mkdir "$HOME/seed"
cd "$HOME/seed"
${seedScript}
git worktree add --quiet --detach "$project" HEAD
cd "$project"
`;
  const lines = await commandLines(env, lease, { command: '/bin/sh', args: ['-c', `set -eu
${init}
test -f .git
test "$(cat file.txt)" = initial
test ! -e untracked.txt
test -z "$(git status --porcelain)"
git rev-parse HEAD`] }, signal);
  const head = lines.at(-1);
  if (!head?.match(/^[0-9a-f]{40}$/)) throw Error('Missing Git worktree');
  return head;
}

export interface WorkspaceConfig {
  /** Absolute path to an unwrapped native CLI, used only by the trusted local worktree test. */
  codex?: string;
  sandbox?: { endpoint: string; apiKey?: string; gateway: string };
  image?: string;
}

const installedWorker = '/opt/anyswarm/dist/src/native-sessions/worker.js';
/** This probe additionally confines its local client. The public worktree adapter alone is trusted. */
async function localCommand(repository: string, binary?: string): Promise<SessionCommand> {
  if (!binary) throw Error('Specify the native Codex executable');
  const cli = await realpath(binary);
  const codeHost = join(dirname(cli), 'codex-code-mode-host');
  await access(cli, constants.X_OK);
  await access(codeHost, constants.X_OK);
  await access('/usr/bin/bwrap', constants.X_OK);
  const sdk = fileURLToPath(new URL('../../../', import.meta.resolve('@anyswarm/core/sessions')));
  const launcher = `exec /usr/bin/bwrap --unshare-user --unshare-pid --unshare-ipc --new-session --die-with-parent \\
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \\
    --proc /proc --dev /dev --tmpfs /tmp --bind "$HOME" "$HOME" --bind "$PWD" "$PWD" \\
    --ro-bind "$1/.git" "$1/.git" --ro-bind "$2/package.json" /opt/anyswarm/package.json \\
    --ro-bind "$2/dist/src" /opt/anyswarm/dist/src --ro-bind "$3" /opt/bin/node --ro-bind "$4" /opt/bin/codex \\
    --ro-bind "$5" /opt/bin/codex-code-mode-host \\
    --setenv PATH /opt/bin:/usr/bin:/bin --chdir "$PWD" /opt/bin/node "${installedWorker}"`;
  return { command: '/bin/sh', args: ['-c', launcher, 'member', repository, sdk, process.execPath, cli, codeHost] };
}

export interface WorkspaceProof {
  remote: EnvironmentEvent[];
  absent: string[];
  networkRemoved?: boolean;
  sourcePreserved?: boolean;
  initialHead?: string;
  imageId?: string;
  candidateDigest?: string;
}

export async function provision(target: EnvironmentName, directory: string, config: WorkspaceConfig) {
  const proof: WorkspaceProof = { remote: [], absent: [] };
  const root = join(directory, 'leases');
  const observe = (event: EnvironmentEvent) => { proof.remote.push(event); };
  if (target === 'worktree') {
    const seed = await disposableSeed(join(directory, 'user'));
    proof.initialHead = seed.revision;
    const environment = localWorktree({ root, repository: seed.path, projectsRoot: join(seed.path, '.worktree') });
    const command = await localCommand(seed.path, config.codex);
    return {
      listen: '127.0.0.1', command, binary: '/opt/bin/codex', proof,
      connect: (_port: number) => environment,
      async close() { proof.sourcePreserved = await seed.unchanged(); },
    };
  }
  const image = config.image;
  if (!image) throw Error('Missing deployment image');
  const command = { command: '/usr/bin/node', args: [installedWorker] };
  const metadata = JSON.parse(await docker('image', 'inspect', image))[0];
  proof.imageId = metadata.Id;
  proof.candidateDigest = metadata.Config.Labels?.['org.anyswarm.archive.sha256'];
  if (target === 'opensandbox') {
    const sandbox = config.sandbox;
    if (!sandbox?.endpoint || !sandbox.gateway) throw Error('Missing OpenSandbox deployment');
    return {
      listen: sandbox.gateway, command, binary: undefined, proof,
      connect: (port: number) => openSandboxEnvironment({
        root, image, endpoint: sandbox.endpoint, apiKey: sandbox.apiKey, observe, timeoutSeconds: 900,
        networkPolicy: { defaultAction: 'deny', egress: [{ action: 'allow', target: sandbox.gateway, ports: [port] }] },
      }),
      async close() {
        for (const resource of proof.remote.filter(item => item.kind === 'allocated')) {
          const url = new URL(sandbox.endpoint);
          url.pathname = url.pathname.replace(/\/$/, '').replace(/\/v1$/, '') +
            '/v1/sandboxes/' + encodeURIComponent(resource.resourceId);
          const response = await fetch(url, {
            headers: sandbox.apiKey ? { 'OPEN-SANDBOX-API-KEY': sandbox.apiKey } : {},
            redirect: 'error', signal: AbortSignal.timeout(10_000),
          });
          await response.body?.cancel();
          if (response.status === 404) proof.absent.push(resource.resourceId);
        }
      },
    };
  }
  const network = 'anyswarm-trial-' + randomUUID();
  await docker('network', 'create', '--internal', '--opt', 'com.docker.network.bridge.enable_icc=false', network);
  const close = async () => {
    await docker('network', 'rm', network);
    proof.networkRemoved = true;
    for (const resource of proof.remote.filter(item => item.kind === 'allocated')) {
      if (!await docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + resource.resourceId))
        proof.absent.push(resource.resourceId);
    }
  };
  try {
    const listen: string = JSON.parse(await docker('network', 'inspect', network))[0].IPAM.Config[0].Gateway;
    return { listen, command, binary: undefined, proof,
      connect: (_port: number) => dockerEnvironment({ root, image: metadata.Id, network, observe }), close };
  } catch (error) {
    await close();
    throw error;
  }
}
