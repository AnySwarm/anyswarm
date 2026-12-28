import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { registry, type Lock } from './registry.ts';
import { fileDigest, requireValue } from './model.ts';

const exec = promisify(execFile);
const repoNames: Record<string, string> = { L: 'LEGION_REF', A: 'AGENSH_REF' };
const interpreters: Record<string, string> = { L: 'LEGION_PYTHON', A: 'AGENSH_PYTHON' };

export async function checkSource(group: string, lock: Lock) {
  const key = repoNames[group];
  if (!key) return;
  const dir = process.env[key];
  if (!dir) return key + ' is unset. Provide the pinned, clean reference checkout.';
  const pin = lock.upstream[group];
  try {
    const git = async (...args: string[]) =>
      (await exec('git', ['-C', dir, ...args], { timeout: 30_000 })).stdout.trim();
    if (
      (await git('rev-parse', 'HEAD')) !== pin.revision ||
      (await git('rev-parse', 'HEAD^{tree}')) !== pin.tree ||
      (await git('status', '--porcelain'))
    )
      return key + ' is dirty or differs from ' + pin.revision;
    for (const [name, digest] of Object.entries(pin.files))
      if (digest !== (await fileDigest(join(dir, name)))) return key + ' file digest mismatch: ' + name;
    return undefined;
  } catch {
    return key + ' cannot be checked at ' + pin.revision;
  }
}

export function interpreter(group: string) {
  return process.env[interpreters[group]] ?? 'python3';
}

/** Native clients receive only controlled loopback configuration. Do not forward
 * arbitrary provider credentials, npm configuration, Git helpers or user state. */
export function environment(work: string, side: 'ref' | 'candidate', vector?: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: work,
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    HF_HUB_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    PIP_NO_INDEX: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  if (side === 'ref' && process.env.FIDELITY_NPM_CACHE) env.npm_config_cache = process.env.FIDELITY_NPM_CACHE;
  for (const name of Object.keys(process.env)) {
    if (name === 'FIDELITY_SANDBOX_CONFIG' && (side === 'ref' || vector !== 'P5')) continue;
    if (
      (side === 'ref' && /^(LEGION|AGENSH)_(REF|PYTHON)$/.test(name)) ||
      (side === 'candidate' && vector === 'handover' && /^AGENSH_(REF|PYTHON)$/.test(name)) ||
      /^FIDELITY_(CODEX|PI_MODULE|SANDBOX_CONFIG|WORKER_IMAGE|AGENSH_PROMPTS)$/.test(name)
    ) {
      requireValue(
        !/(TOKEN|SECRET|API_KEY|PASSWORD)/.test(name),
        'Unexpected credential in controlled configuration',
      );
      env[name] = process.env[name];
    }
  }
  return env;
}

export async function doctor(lock: Lock) {
  const inspect = async (exe: string, ...args: string[]) => {
    try {
      return (await exec(exe, args, { timeout: 10_000 })).stdout.trim().split('\n')[0] || null;
    } catch {
      return null;
    }
  };
  const sources = await Promise.all(
    Object.entries(lock.upstream).map(async ([group, ref]) => ({
      group,
      required: ref.revision,
      problem: (await checkSource(group, lock)) ?? null,
      python: await inspect(interpreter(group), '--version'),
    })),
  );
  const exists = async (file?: string) =>
    file
      ? stat(file).then(
          (s) => s.isFile(),
          () => false,
        )
      : false;
  const codex = process.env.FIDELITY_CODEX;
  const nativeHash = codex && (await exists(codex)) ? await fileDigest(codex) : null;
  let pi: string | null = null;
  if (process.env.FIDELITY_PI_MODULE) {
    try {
      const pkg = JSON.parse(
        await readFile(join(process.env.FIDELITY_PI_MODULE, '../../package.json'), 'utf8'),
      );
      if (await exists(process.env.FIDELITY_PI_MODULE)) pi = pkg.name + '@' + pkg.version;
    } catch {
      /* missing */
    }
  }
  const names: Record<string, string | undefined> = {
    mysql: 'mysql:8.4',
    gitea: 'docker.gitea.com/gitea:1.22.6',
    mattermost: 'mattermost/mattermost-team-edition:10.6',
    retiredPlugin: 'anyswarm-fidelity-agensh-secret:b1b4a11',
    neutral: 'anyswarm-fidelity-agensh-native:python313',
    legionPi: 'anyswarm-fidelity-legion-pi:1.5.0',
    workerImage: process.env.FIDELITY_WORKER_IMAGE,
  };
  const images = Object.fromEntries(
    await Promise.all(
      Object.entries(names).map(
        async ([key, name]) =>
          [
            key,
            name ? await inspect('docker', 'image', 'inspect', name, '--format', '{{.Id}}') : null,
          ] as const,
      ),
    ),
  );
  const capabilities: Record<string, unknown> = {
    node24: Number(process.versions.node.split('.')[0]) >= 24 ? process.version : null,
    git: await inspect('git', '--version'),
    python: await inspect('python3', '--version'),
    docker: await inspect('docker', 'version', '--format', '{{.Server.Version}}'),
    compose: await inspect('docker', 'compose', 'version'),
    podman: await inspect('podman', '--version'),
    legion: !sources.find((s) => s.group === 'L')?.problem,
    agensh: !sources.find((s) => s.group === 'A')?.problem,
    agenshPrompts: process.env.FIDELITY_AGENSH_PROMPTS
      ? await exists(process.env.FIDELITY_AGENSH_PROMPTS + '/prompts/kickoff.txt')
      : 'export from pinned AGENSH_REF per A16',
    legionPython: await inspect(interpreter('L'), '-IB', '-c', 'import legion,harbor,httpx;print("ok")'),
    agenshPython: await inspect(
      interpreter('A'),
      '-IB',
      '-c',
      'import fastapi,aiomysql,uvicorn,pydantic;print("ok")',
    ),
    'native-codex': nativeHash === lock.layers.nativeSha256 ? nativeHash : null,
    piModule: pi === lock.layers.pi ? pi : null,
    worktree: await exists('/usr/bin/bwrap'),
    opensandbox: await exists(process.env.FIDELITY_SANDBOX_CONFIG),
    npmCache:
      !!process.env.FIDELITY_NPM_CACHE &&
      (await stat(join(process.env.FIDELITY_NPM_CACHE, '_cacache')).then(
        (s) => s.isDirectory(),
        () => false,
      )),
    ...images,
  };
  for (const [key, tag] of Object.entries(names))
    if (tag && lock.layers.images[tag] && images[key] !== lock.layers.images[tag]) capabilities[key] = null;
  const groups: Record<string, { available: string[]; missing: Record<string, string[]> }> = {};
  for (const row of (await registry()).values()) {
    const program = (groups[row.id[0]] ??= { available: [], missing: {} });
    for (const v of row.vectors) {
      const key = row.id + '/' + v.name;
      const missing = v.requires!.filter((k) => !capabilities[k]);
      if (missing.length) program.missing[key] = missing;
      else program.available.push(key);
    }
  }
  return {
    offline: true,
    modelRequests: 0,
    sources,
    capabilities,
    groups,
    measured: { pi, nativeHash, images },
    clock: { monotonic: performance.now() >= 0, timeUnit: 'ms' },
    storage: 'Node built-in SQLite',
    note: 'Read-only availability. No service login, image start, client launch, inference or behavior verdict.',
  };
}
