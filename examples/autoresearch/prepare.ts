import { availableParallelism, freemem } from 'node:os';
import type { ModelConfig, SandboxConfig } from '@anyswarm/core';
import type { FrontierConfiguration } from './demo.js';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { frontierBudget, frontierHome, modelConfigurationError, type ResearchBudget } from './config.js';
import { bbqFinalCorrectness, bridgeDockerfile, bridgeWorkflow, defaultFrontierTask, digest, FrontierRun, frontierTaskFile, frontierValidFinalSummary, installBridge, judgeImages, preparePumpkin,
  type FrontierPaths, type FrontierTaskContract, type JudgeImages } from './frontiercs2.js';
import { command, requireSuccess } from './process.js';
import { withDeadline } from './research-service.js';

const upstream = 'https://github.com/FrontierCS/FrontierCS-2.git';
const directories = (task: FrontierTaskContract) => ['fetch', 'lib', 'shared', `tasks/${task.id}`];
const GiB = 1024 ** 3;
const prepareTimeout = 2_700_000;
const pinFiles = (task: FrontierTaskContract) => ['.pumpkinversion', 'PUMPKIN.star', 'pumpkin', ...directories(task)];

export function resourcePlan(budget: ResearchBudget, sandbox: SandboxConfig, controllerWorkers?: number, task = defaultFrontierTask) {
  const lifecycle = URL.parse(sandbox.endpoint ?? sandbox.lifecycleBaseUrl ?? 'http://127.0.0.1');
  const localCount = controllerWorkers ?? (lifecycle !== null && ['localhost', '127.0.0.1', '[::1]'].includes(lifecycle.hostname) ? budget.workers : 0);
  const bridge = { role: 'Pumpkin submission role', count: 1, cpu: task.bridgeCpu, memoryGiB: task.bridgeMemoryGiB, placement: 'controller' };
  const judge = { role: 'Active official judge', count: 1, cpu: task.judgeCpu, memoryGiB: task.judgeMemoryGiB, placement: 'controller' };
  const controller = { role: 'Controller, services and headroom', count: 1, cpu: 2, memoryGiB: 2, placement: 'controller' };
  const workers = [
    { role: 'AnySwarm Workers', count: localCount, cpu: 2, memoryGiB: 4, placement: 'controller' },
    { role: 'AnySwarm Workers', count: budget.workers - localCount, cpu: 2, memoryGiB: 4, placement: 'opensandbox' },
  ].filter(role => role.count > 0);
  const totals = (roles: (typeof controller)[]) => ({
    roles, cpu: roles.reduce((sum, role) => sum + role.count * role.cpu, 0),
    memoryGiB: roles.reduce((sum, role) => sum + role.count * role.memoryGiB, 0),
    diskGiB: 12, gpu: 0,
  });
  return {
    prepare: totals([bridge, judge, controller, { role: 'Image build headroom', count: 1, cpu: 2, memoryGiB: 4, placement: 'controller' }]),
    run: totals([...workers, bridge, judge, controller]),
    localWorkers: localCount > 0,
  };
}

export interface Check { name: string; ok: boolean; detail: string }

export async function checkModelRoute(model: ModelConfig, executor: FrontierConfiguration['executor'], signal: AbortSignal): Promise<Check[]> {
  const problem = modelConfigurationError(model, executor);
  const config = { name: 'model-config', ok: !problem, detail: problem ?? 'A model, protocol and endpoint are configured.' };
  if (problem) return [config];
  const name = 'model-http';
  try {
    const response = await fetch(model.upstream.url, {
      method: 'HEAD', headers: model.upstream.headers, redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    const reachable = response.ok || [405, 501].includes(response.status);
    const headOnly = !(model.provider === 'kimi_proxy' && model.model === 'k3') && [400, 404].includes(response.status);
    const detail = reachable ? `Endpoint responded to HEAD (HTTP ${response.status}).`
      : headOnly ? `Endpoint is reachable; its HEAD probe returned HTTP ${response.status}. Confirm the configured POST route on the first run.`
      : [401, 403].includes(response.status) ? `HEAD denied (HTTP ${response.status}). Check your endpoint token and access policy.`
      : `Unexpected HEAD response (HTTP ${response.status}). Check the configured endpoint and protocol.`;
    return [config, { name, ok: reachable || headOnly, detail }];
  } catch {
    signal.throwIfAborted();
    return [config, { name, ok: false, detail: 'Could not reach the configured model endpoint within 5 seconds. Check its URL, DNS and network access from the controller.' }];
  }
}

interface Prepared {
  version: 2;
  revision: string;
  pumpkin: string;
  sourceDigest: string;
  bridgeDigest: string;
  bridgeImage: string;
  judges: JudgeImages;
  dockerContext: string;
  referenceRecord: string;
  task?: string;
}

function paths(home: string, dockerContext: string, task: FrontierTaskContract, containerd?: FrontierPaths['containerd']): FrontierPaths {
  return { source: join(home, 'bridge'), config: join(home, 'pumpkin.toml'), dockerContext, cache: join(home, 'cache'), task, containerd };
}

export const starterPath = (home: string, task = defaultFrontierTask) => join(home, 'reference', 'tasks', task.id, 'repo');

export async function loadPrepared(home = frontierHome(), task = defaultFrontierTask, containerd?: FrontierPaths['containerd']) {
  const saved = await readFile(join(home, 'prepared.json'), 'utf8')
    .then(raw => JSON.parse(raw) as Prepared)
    .catch(() => { throw new Error('Prepare this state directory first with anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts.'); });
  if (saved.version !== 2 || saved.revision !== task.revision || saved.pumpkin !== task.pumpkin ||
      (saved.task ?? defaultFrontierTask.id) !== task.id ||
      !/^[a-zA-Z0-9._-]+$/.test(saved.dockerContext)) throw new Error('Run anyswarm run ./prepare-demo.ts with the same --config to refresh this demo.');
  const locations = paths(home, saved.dockerContext, task, containerd);
  const reference = join(home, 'reference');
  const [bridgeDigest, sourceDigest] = await Promise.all([treeDigest(locations.source, task), treeDigest(reference, task)]);
  const activeWorkflow = await readFile(join(locations.source, 'lib', 'fcs.star'), 'utf8');
  const officialWorkflow = await readFile(join(reference, 'lib', 'fcs.star'), 'utf8');
  const roleDockerfile = await readFile(join(locations.source, 'lib', 'anyswarm-bridge', 'Dockerfile'), 'utf8');
  const activeConfig = await readFile(locations.config, 'utf8');
  if (saved.bridgeDigest !== bridgeDigest || saved.sourceDigest !== sourceDigest || activeWorkflow !== bridgeWorkflow(officialWorkflow) ||
    roleDockerfile !== bridgeDockerfile || activeConfig !== pumpkinConfig(locations)) throw new Error('Prepared FrontierCS-2 materials changed. Run prepare-demo.ts with your configuration to refresh it.');
  const starter = starterPath(home, task);
  const required = task.id === defaultFrontierTask.id ? ['README.md', 'include/binaryfusefilter.h'] : ['README.md'];
  const tracked = requireSuccess(await command('git', ['ls-files', '--', ...required],
    { cwd: starter, timeoutMs: 5000 }), 'Validate tracked FrontierCS-2 starter');
  if (required.some(file => !tracked.split('\n').includes(file))) {
    throw new Error('The pinned Git starter is missing required tracked files. Run prepare-demo.ts with your configuration to refresh it.');
  }
  return { saved, paths: locations, starter };
}

async function treeDigest(root: string, task: FrontierTaskContract) {
  const hashes: { relative: string; digest: string }[] = [];
  async function visit(relative: string) {
    const absolute = join(root, relative);
    const metadata = await lstat(absolute);
    if (metadata.isDirectory()) {
      for (const item of (await readdir(absolute)).sort()) await visit(join(relative, item));
    } else if (metadata.isFile()) {
      hashes.push({ relative, digest: digest(await readFile(absolute)) });
    } else throw new Error('Unexpected link or special file in pinned task materials');
  }
  for (const relative of pinFiles(task)) await visit(relative);
  return digest(JSON.stringify(hashes));
}

async function sourceAt(home: string, task: FrontierTaskContract, signal: AbortSignal) {
  const cached = join(home, 'reference');
  if (await readFile(join(cached, '.pumpkinversion'), 'utf8').catch(() => '') === task.pumpkin + '\n') {
    const head = await command('git', ['rev-parse', 'HEAD'], { cwd: cached, timeoutMs: 5000, signal });
    const status = await command('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: cached, timeoutMs: 10_000, signal });
    if (head.stdout.trim() === task.revision && status.code === 0 && !status.stdout.trim()) return cached;
    throw new Error('Prepared reference source has local changes. Move it aside and run prepare-demo.ts again with your configuration.');
  }
  const temp = await mkdtemp(join(home, 'source-'));
  const git = async (args: string[], timeoutMs: number) => requireSuccess(await command('git', args,
    { cwd: temp, timeoutMs, env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' }, signal }), 'Prepare pinned FrontierCS-2 source');
  try {
    await git(['init', '--quiet'], 5000);
    await git(['remote', 'add', 'origin', upstream], 5000);
    const shared = directories(task);
    await git(['fetch', '--quiet', '--filter=blob:none', '--depth=1', 'origin', task.revision], 240_000);
    await git(['sparse-checkout', 'set', '--cone', ...shared], 30_000);
    await git(['checkout', '--quiet', '--detach', task.revision], 240_000);
    await git(['lfs', 'pull', '--include', shared.map(item => item + '/**').join(',')], 240_000);
    if ((await readFile(join(temp, '.pumpkinversion'), 'utf8')).trim() !== task.pumpkin) throw new Error('Unexpected Pumpkin release pin');
    await rename(temp, cached);
    return cached;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function pumpkinConfig({ containerd, dockerContext }: FrontierPaths) {
  if (!containerd) return `[docker]\ncontext = ${JSON.stringify(dockerContext)}\n\n[providers.local.docker]\n`;
  return `[buildkit]\nhost = ${JSON.stringify(containerd.buildkit)}\n\n[containerd]\nsocket = ${JSON.stringify(containerd.socket)}\nnamespace = ${JSON.stringify(containerd.namespace)}\n\n[providers.local.containerd]\n`;
}

async function verifyReference(record: string, task: FrontierTaskContract, signal: AbortSignal) {
  const outcome = JSON.parse(await readFile(join(record, 'outcome.json'), 'utf8'));
  const events = (await readFile(join(record, 'log.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const actions = events.flatMap(entry => entry.actions ?? []);
  const train = actions.find(action => action.kind === 'start_call' && action.grant === 'train');
  const final = actions.find(action => action.kind === 'start_final_call');
  const submission = outcome.agents?.find((agent: { role: string }) => agent.role === 'agent')?.submission;
  const returned = (job: number) => events.find(({ event }) => event?.job === job && event.kind === 'call_returned')?.event.returned;
  const measured = (values: { name: string; value: unknown }[] | undefined, name: string) => values?.find(row => row.name === name)?.value;
  const trainScore = measured(train && returned(train.job), 'raw_score');
  const finalScore = measured(outcome.verdict?.result?.values, 'score');
  const verdict = measured(outcome.verdict?.result?.values, 'summary');
  if (outcome.state !== 'finished' || outcome.verdict?.kind !== 'returned' || outcome.usage?.model_requests !== 0 ||
      !submission?.finalized || typeof trainScore !== 'number' || !Number.isFinite(trainScore) || trainScore <= 0 ||
      !final || !returned(final.job) || typeof finalScore !== 'number' || !Number.isFinite(finalScore) ||
      !frontierValidFinalSummary(task.id, verdict) ||
      !final.selections?.some((item: { role: string; selection?: { digest?: string } }) =>
        item.role === 'agent' && item.selection?.digest === submission.payload?.digest)) {
    throw new Error(`The reference record does not establish completed no-model train and final: ${record}`);
  }
  if (task.id === 'bbq_packet_scheduling' && !await bbqFinalCorrectness(record, final.job, submission.payload.digest, signal)) {
    throw new Error('The official BBQ reference failed a correctness check');
  }
  return await judgeImages(record);
}

async function referenceRecord(source: string, state: FrontierPaths, home: string, task: FrontierTaskContract, signal: AbortSignal) {
  const runs = await mkdtemp(join(home, 'reference-'));
  const reference = new FrontierRun({ ...state, source }, runs);
  try {
    const result = await command('./pumpkin', ['run', frontierTaskFile(task), '--arg', 'agent=reference', '--arg', `deadline_seconds=${task.judgeSeconds + 180}`,
      '--config', state.config, '--runs', runs, '--wait', '--outcome'], {
      cwd: source, signal, timeoutMs: prepareTimeout + 2000 * task.judgeSeconds, env: { ...process.env, XDG_CACHE_HOME: state.cache },
    });
    await writeFile(join(runs, 'launcher.log'), result.stdout + '\n' + result.stderr, { mode: 0o600 });
    requireSuccess(result, 'Official no-model reference self-check');
    for (const entry of await readdir(runs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const record = join(runs, entry.name);
      const judges = await verifyReference(record, task, signal);
      return { record, judges };
    }
    throw new Error(`The reference record does not establish completed train and final: ${runs}`);
  } finally {
    if (await reference.close() !== 'complete') throw new Error(`Pumpkin reference cleanup is pending: ${runs}`);
  }
}

export async function prepareFrontier({ signal, progress, configuration, checkOnly = false }: {
  signal: AbortSignal; progress: (message: string) => void; configuration: FrontierConfiguration; checkOnly?: boolean;
}) {
  const { frontierStateDir: home, executor, image, model, sandbox, connection, preparedWorker } = configuration;
  const task = configuration.taskContract ?? defaultFrontierTask;
  const containerd = configuration.pumpkinContainerd;
  const budget = frontierBudget(configuration.budget);
  const resources = resourcePlan(budget, sandbox, configuration.controllerWorkers, task);
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  await mkdir(home, { recursive: true, mode: 0o700 });
  check('linux-x86-64', process.platform === 'linux' && process.arch === 'x64', 'FrontierCS-2 requires Linux x86-64.');
  await Promise.all([
    ['git', ['--version'], 'Install Git.'], ['git-lfs', ['version'], 'Install Git LFS and expose git-lfs on PATH.'],
    ['python3', ['--version'], 'Install Python 3.'],
  ].map(async ([tool, args, remedy]) => {
    const result = await command(tool as string, args as string[], { timeoutMs: 5000, signal }).catch(() => undefined);
    check(tool as string, result?.code === 0, result?.stdout.trim() || remedy as string);
  }));
  const installer = await command('/bin/sh', ['-c', 'for tool in sha256sum tar xz flock; do command -v "$tool" >/dev/null || printf "%s " "$tool"; done; command -v curl >/dev/null || command -v wget >/dev/null || printf "curl/wget"'],
    { timeoutMs: 5000, signal }).catch(() => undefined);
  const missing = installer?.stdout.trim();
  check('pumpkin-tools', installer?.code === 0 && !missing, installer?.code === 0 && !missing
    ? 'Found downloader, SHA-256, tar, xz and flock.'
    : `Install curl, ca-certificates, coreutils, tar, xz-utils and util-linux.${missing ? ` Missing: ${missing}.` : ''}`);
  const local = await command('docker', ['context', 'show'], { timeoutMs: 5000, signal }).catch(() => undefined);
  const dockerContext = local?.code === 0 ? local.stdout.trim() : '';
  const validContext = /^[a-zA-Z0-9._-]+$/.test(dockerContext);
  check('docker-cli', validContext, validContext ? dockerContext : 'Install Docker CLI and select a local context.');
  const buildx = validContext ? await command('docker', ['--context', dockerContext, 'buildx', 'version'],
    { timeoutMs: 5000, signal }).catch(() => undefined) : undefined;
  check('docker-buildx', buildx?.code === 0, buildx?.code === 0 ? buildx.stdout.trim()
    : 'Install the Docker Buildx plugin for your Docker CLI and verify it with docker buildx version.');
  const info = validContext ? await command('docker', ['--context', dockerContext, 'info', '--format',
    '{{.OSType}} {{.Architecture}} {{.NCPU}} {{.MemTotal}}\n{{json .DriverStatus}}'], { timeoutMs: 8000, signal }).catch(() => undefined) : undefined;
  const [platform, driver] = info?.stdout.trim().split('\n', 2) ?? [];
  const [os, arch, cpu, memory] = platform?.split(/\s+/) ?? [];
  check('docker-daemon', info?.code === 0 && os === 'linux' && ['x86_64', 'amd64'].includes(arch),
    info?.code === 0 ? `${os}/${arch}, ${cpu} CPUs, ${Math.floor(Number(memory) / GiB)} GiB` : 'Start Docker and verify daemon access with docker info.');
  const imageStore = info?.code === 0 && driver?.includes('"io.containerd.snapshotter.v1"');
  if (containerd) {
    const [runner, builder] = await Promise.all([
      command('ctr', ['--address', containerd.socket, '--namespace', containerd.namespace, 'version'], { timeoutMs: 5000, signal }).catch(() => undefined),
      command('buildctl', ['--addr', containerd.buildkit, 'debug', 'workers'], { timeoutMs: 5000, signal }).catch(() => undefined),
    ]);
    const available = runner?.code === 0 && builder?.code === 0;
    check('pumpkin-containerd', available, available ? 'The dedicated containerd and BuildKit endpoints responded.'
      : 'Start an accessible containerd namespace and standalone BuildKit containerd worker for that namespace.');
    if (task.id === 'bbq_packet_scheduling') {
      const zstd = await command('zstd', ['--version'], { timeoutMs: 5000, signal }).catch(() => undefined);
      check('zstd', zstd?.code === 0, zstd?.code === 0 ? 'Found zstd for BBQ final evidence.' : 'Install zstd to read official BBQ final evidence.');
    }
  } else {
    check('docker-image-store', !!imageStore, imageStore ? 'Docker uses the containerd image store.'
      : 'Pumpkin requires the containerd image store. Check docker info --format "{{ .DriverStatus }}" and see the Docker setup section of README.md.');
  }
  const availableCpu = Math.min(availableParallelism(), Number(cpu));
  const availableMemory = Math.min(freemem(), Number(memory)) / GiB;
  const disk = await statfs(home);
  const tmp = await statfs(process.env.TMPDIR ?? '/tmp');
  const diskGiB = disk.bavail * disk.bsize / GiB;
  const tmpGiB = tmp.bavail * tmp.bsize / GiB;
  for (const [phase, plan] of [['prepare', resources.prepare], ['run', resources.run]] as const) {
    const local = plan.roles.filter(role => role.placement === 'controller');
    const localCpu = local.reduce((sum, role) => sum + role.cpu * role.count, 0);
    const localMemory = local.reduce((sum, role) => sum + role.memoryGiB * role.count, 0);
    check(phase + '-capacity', availableCpu >= localCpu && availableMemory >= localMemory,
      `Controller needs ${localCpu} vCPU and ${localMemory} GiB available for ${phase}. Observed: ${Number.isFinite(availableCpu) ? availableCpu : 'unknown'} vCPU and ${Number.isFinite(availableMemory) ? Math.floor(availableMemory) : 'unknown'} GiB. For run capacity, reduce budget.workers or use a larger host.`);
  }
  check('storage', diskGiB >= resources.prepare.diskGiB && disk.ffree >= 25_000 && tmp.ffree >= 25_000 && tmpGiB >= 1,
    `State: ${Math.floor(diskGiB)} GiB, ${disk.ffree} inodes. Temporary storage: ${Math.floor(tmpGiB)} GiB, ${tmp.ffree} inodes. Allow 12 GiB for state, 1 GiB for temporary files and 25000 free inodes on both mounts.`);
  checks.push(...await checkModelRoute(model, executor, signal));
  const placement = typeof executor === 'string' ? executor : executor?.kind;
  check('executor', !!placement && !!image, placement && image
    ? `Selected backend: ${placement}; Worker image: ${image}. The first Worker startup checks executor compatibility.`
    : 'Run anyswarm setup --backend pi or --backend codex, or configure executor and its matching image.');
  check('callback', !!(connection.advertiseHost || connection.publicUrl),
    connection.advertiseHost || connection.publicUrl
      ? 'Runtime callback is configured. Use anyswarm doctor --smoke to check guest connectivity.'
      : 'Configure ANYSWARM_ADVERTISE_HOST or ANYSWARM_RUNTIME_PUBLIC_URL for the Worker callback, or run anyswarm setup.');
  const limits = sandbox.resourceLimits;
  check('worker-spec', limits?.cpu === '2' && limits.memory === '4Gi',
    'FrontierCS-2 reserves 2 vCPU and 4 GiB per Worker. Keep sandbox.resourceLimits.cpu=2 and memory=4Gi.');
  if (configuration.sandboxProvider) {
    const provider = configuration.sandboxProvider;
    try {
      await withDeadline(AbortSignal.any([signal, AbortSignal.timeout(20_000)]), () => provider.preflight());
      check('opensandbox', provider.capabilities.networkAllowlist === true,
        'Sandbox Provider preflight returned. FrontierCS-2 requires the Provider to enforce a network allowlist.');
    } catch {
      signal.throwIfAborted();
      check('opensandbox', false, 'Sandbox Provider preflight failed. Check the endpoints, Lifecycle keys and SSH forwards for both machines.');
    }
  } else try {
    const base = sandbox.endpoint ?? sandbox.lifecycleBaseUrl;
    if (!base) throw new Error('Lifecycle endpoint is required');
    const url = base.replace(/\/$/, '') + '/sandboxes?page=1&pageSize=1';
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const [authenticated, anonymous] = await Promise.all([
      fetch(url, { redirect: 'error', signal: deadline, headers: { 'OPEN-SANDBOX-API-KEY': sandbox.apiKey ?? '' } }),
      fetch(url, { redirect: 'error', signal: deadline }),
    ]);
    const ok = Boolean(sandbox.apiKey && authenticated.ok && [401, 403].includes(anonymous.status) && sandbox.egressMode === 'dns+nft');
    await Promise.all([authenticated.body?.cancel(), anonymous.body?.cancel()]);
    check('opensandbox', ok, ok ? 'Authenticated Lifecycle endpoint and configured dns+nft egress.'
      : 'Run anyswarm setup and anyswarm doctor. For an existing deployment configure the Lifecycle endpoint, API key and dns+nft egress.');
  } catch {
    signal.throwIfAborted();
    check('opensandbox', false, 'Could not reach the configured Lifecycle endpoint. Run anyswarm setup or check the existing service with anyswarm doctor.');
  }
  if (resources.localWorkers) {
    const worker = validContext && image && await command('docker', ['--context', dockerContext, 'image', 'inspect', '--format', '{{.Id}}', preparedWorker ?? image],
      { timeoutMs: 8000, signal }).catch(() => undefined);
    check('worker-image', !!worker && worker.code === 0, worker && worker.code === 0 ? `Docker resolved ${worker.stdout.trim()} for ${image}.`
      : 'Run anyswarm setup to prepare the selected Worker on this Docker daemon, or select its image in the configuration.');
  } else {
    check('worker-image', !!image, 'Worker is assigned to the existing OpenSandbox service. Confirm the image is available there with anyswarm doctor --mode existing --smoke.');
  }
  const savedManifest = await readFile(join(home, 'prepared.json'), 'utf8').then(raw => JSON.parse(raw) as Prepared).catch(() => undefined);
  check('task-materials', !savedManifest || savedManifest.dockerContext === dockerContext,
    !savedManifest ? 'The pinned task will be downloaded and checked during prepare.'
      : savedManifest.dockerContext === dockerContext ? 'Prepared manifest found. Prepare verifies its material and image identities before reuse.'
      : 'The state directory belongs to another Docker context. Set ANYSWARM_AUTORESEARCH_STATE_DIR to a fresh directory for this context.');
  const report = { ok: checks.every(row => row.ok), benchmark: task.revision, task: task.id, pumpkin: task.pumpkin, budget, resources, checks, home,
    model: { provider: model?.provider || null, id: model?.model || null }, modelInference: 'not-attempted' as const };
  if (!report.ok || checkOnly) return report;
  signal.throwIfAborted();
  const state = paths(home, dockerContext, task, containerd);
  const lock = join(home, 'preparing');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('FrontierCS-2 preparation is already active. Inspect the preparing directory before retrying.'); });
  try {
    progress('Checking pinned FrontierCS-2 source and Git LFS material.');
    const source = await sourceAt(home, task, signal);
    const sourceDigest = await treeDigest(source, task);
    const current = await loadPrepared(home, task, containerd).catch(() => undefined);
    if (current?.saved.sourceDigest === sourceDigest && current.saved.dockerContext === dockerContext &&
        await readFile(join(current.saved.referenceRecord, 'outcome.json'), 'utf8').catch(() => '')) {
      const judges = await verifyReference(current.saved.referenceRecord, task, signal);
      if (JSON.stringify(judges) !== JSON.stringify(current.saved.judges)) throw new Error('Prepared judge identity changed.');
      const images = [current.saved.bridgeImage, ...Object.values(judges)];
      const cached = containerd
        ? await command('ctr', ['--address', containerd.socket, '--namespace', containerd.namespace, 'images', 'ls'], { timeoutMs: 8000, signal })
        : await command('docker', ['--context', dockerContext, 'image', 'inspect', ...images], { timeoutMs: 8000, signal });
      if (cached.code === 0 && (!containerd || images.every(image => cached.stdout.split(/\s+/).includes(image)))) {
        return { ...report, ok: true, reused: true, prepared: current.saved };
      }
    }
    await writeFile(state.config, pumpkinConfig(state), { mode: 0o600 });
    await preparePumpkin(source, state.cache, signal, task);
    progress('Validating official FrontierCS-2 reference and building pinned judge images.');
    const reference = await referenceRecord(source, state, home, task, signal);
    await mkdir(state.source, { recursive: true, mode: 0o700 });
    for (const relative of pinFiles(task)) await cp(join(source, relative), join(state.source, relative), { recursive: true });
    await installBridge(state.source);
    progress('Preparing the authorized AnySwarm submission role and checking its grants.');
    const bridgeRuns = await mkdtemp(join(home, 'bridge-check-'));
    const bridge = new FrontierRun(state, bridgeRuns);
    try {
      await bridge.start(120, signal, prepareTimeout, budget.maxEvaluations);
      if (JSON.stringify(bridge.judges) !== JSON.stringify(reference.judges)) throw new Error('Submission bridge changed the official judge images');
    }
    finally {
      if (await bridge.close() !== 'complete') throw new Error(`Pumpkin submission role cleanup is pending: ${bridge.record}`);
    }
    const manifest: Prepared = { version: 2, revision: task.revision, pumpkin: task.pumpkin, task: task.id, sourceDigest,
      bridgeDigest: await treeDigest(state.source, task), bridgeImage: bridge.imageId!, dockerContext, referenceRecord: reference.record, judges: reference.judges };
    const pending = join(lock, 'prepared.json');
    await writeFile(pending, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    await rename(pending, join(home, 'prepared.json'));
    return { ...report, ok: true, reused: false, prepared: manifest };
  } catch (error) {
    signal.throwIfAborted();
    const detail = error instanceof Error ? error.message : 'Preparation failed. Check the pinned task and Docker logs.';
    const remedy = detail.includes("can't be tagged") && detail.includes('No such image')
      ? 'Check the selected Docker daemon and Buildx. Try Docker Engine 29 with the official Buildx plugin and the containerd image store, then rerun prepare.\n'
      : '';
    check('prepare-materials', false, remedy + detail);
    return { ...report, ok: false };
  } finally { await rm(lock, { recursive: true, force: true }); }
}
