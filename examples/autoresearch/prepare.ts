import { availableParallelism, freemem } from 'node:os';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultResearchConnection, frontierBudget, frontierHome, kimiModel, type ResearchBudget } from './config.js';
import { bridgeDockerfile, bridgeWorkflow, digest, FrontierRun, frontierRevision, frontierTask, installBridge, judgeImages, pumpkinPin, type FrontierPaths, type JudgeImages } from './frontiercs2.js';
import { command, requireSuccess } from './process.js';

const upstream = 'https://github.com/FrontierCS/FrontierCS-2.git';
const taskPackage = 'tasks/binary_fuse_filter';
const shared = ['fetch', 'lib', 'shared', taskPackage];
const GiB = 1024 ** 3;
const prepareTimeout = 2_700_000;
const pinFiles = ['.pumpkinversion', 'PUMPKIN.star', 'pumpkin', ...shared];

export function resourcePlan(budget: ResearchBudget) {
  const roles = [
    { role: 'AnySwarm Workers', count: budget.workers, cpu: 2, memoryGiB: 4 },
    { role: 'Pumpkin submission role', count: 1, cpu: 2, memoryGiB: 4 },
    { role: 'Active judge', count: 1, cpu: 2, memoryGiB: 4 },
    { role: 'Host and services headroom', count: 1, cpu: 2, memoryGiB: 2 },
    { role: 'Image build headroom', count: 1, cpu: 2, memoryGiB: 4 },
  ];
  return {
    roles, cpu: roles.reduce((n, role) => n + role.count * role.cpu, 0),
    memoryGiB: roles.reduce((n, role) => n + role.count * role.memoryGiB, 0), diskGiB: 12, gpu: 0,
  };
}

export interface Check { name: string; ok: boolean; detail: string }

export async function checkKimiRoute(signal: AbortSignal): Promise<Check[]> {
  let model: ReturnType<typeof kimiModel>;
  try {
    model = kimiModel();
  } catch (error) {
    return [{ name: 'kimi-k3-config', ok: false, detail: (error as Error).message }];
  }

  const config = { name: 'kimi-k3-config', ok: true, detail: 'Configured provider, model ID and fixed Responses URL.' };
  const name = 'kimi-k3-route';
  try {
    const response = await fetch(model.upstream.url, {
      method: 'HEAD', headers: model.upstream.headers, redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    const ok = response.ok || response.status === 405;
    const detail = ok ? `Endpoint responded to HEAD (HTTP ${response.status}).`
      : [401, 403].includes(response.status) ? `HEAD denied (HTTP ${response.status}). Check the proxy's access policy and token.`
      : `Unexpected response to HEAD (HTTP ${response.status}). Check the configured Responses route.`;
    return [config, { name, ok, detail }];
  } catch {
    signal.throwIfAborted();
    return [config, { name, ok: false, detail: 'Could not reach the Responses route within 5 seconds. Check the endpoint and connectivity.' }];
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
  budget: ResearchBudget;
  referenceRecord: string;
}

function paths(home: string, dockerContext: string): FrontierPaths {
  return { source: join(home, 'bridge'), config: join(home, 'pumpkin.toml'), dockerContext, cache: join(home, 'cache') };
}

export async function loadPrepared(home = frontierHome()) {
  const saved = JSON.parse(await readFile(join(home, 'prepared.json'), 'utf8')) as Prepared;
  if (saved.version !== 2 || saved.revision !== frontierRevision || saved.pumpkin !== pumpkinPin ||
      !/^[a-zA-Z0-9._-]+$/.test(saved.dockerContext)) throw new Error('Run anyswarm autoresearch demo frontiercs2 --prepare to refresh this demo.');
  const locations = paths(home, saved.dockerContext);
  const reference = join(home, 'reference');
  const [bridgeDigest, sourceDigest] = await Promise.all([treeDigest(locations.source), treeDigest(reference)]);
  const activeWorkflow = await readFile(join(locations.source, 'lib', 'fcs.star'), 'utf8');
  const officialWorkflow = await readFile(join(reference, 'lib', 'fcs.star'), 'utf8');
  const roleDockerfile = await readFile(join(locations.source, 'lib', 'anyswarm-bridge', 'Dockerfile'), 'utf8');
  const activeConfig = await readFile(locations.config, 'utf8');
  if (saved.bridgeDigest !== bridgeDigest || saved.sourceDigest !== sourceDigest || activeWorkflow !== bridgeWorkflow(officialWorkflow) ||
    roleDockerfile !== bridgeDockerfile || activeConfig !== pumpkinConfig(saved.dockerContext)) throw new Error('Prepared FrontierCS-2 materials changed. Refresh with --prepare.');
  const budget = frontierBudget(saved.budget);
  const starter = join(reference, taskPackage, 'repo');
  const tracked = requireSuccess(await command('git', ['ls-files', '--', 'README.md', 'include/binaryfusefilter.h'],
    { cwd: starter, timeoutMs: 5000 }), 'Validate tracked FrontierCS-2 starter');
  if (!tracked.split('\n').includes('README.md') || !tracked.split('\n').includes('include/binaryfusefilter.h')) {
    throw new Error('The pinned Git starter is missing required tracked files. Refresh with --prepare.');
  }
  return { saved: { ...saved, budget }, paths: locations, budget, starter };
}

async function treeDigest(root: string) {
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
  for (const relative of pinFiles) await visit(relative);
  return digest(JSON.stringify(hashes));
}

async function sourceAt(home: string, signal: AbortSignal) {
  const cached = join(home, 'reference');
  if (await readFile(join(cached, '.pumpkinversion'), 'utf8').catch(() => '') === pumpkinPin + '\n') {
    const head = await command('git', ['rev-parse', 'HEAD'], { cwd: cached, timeoutMs: 5000, signal });
    const status = await command('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: cached, timeoutMs: 10_000, signal });
    if (head.stdout.trim() === frontierRevision && status.code === 0 && !status.stdout.trim()) return cached;
    throw new Error('Prepared reference source has local changes. Move it aside and re-run --prepare.');
  }
  const temp = await mkdtemp(join(home, 'source-'));
  const git = async (args: string[], timeoutMs: number) => requireSuccess(await command('git', args,
    { cwd: temp, timeoutMs, env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' }, signal }), 'Prepare pinned FrontierCS-2 source');
  try {
    await git(['init', '--quiet'], 5000);
    await git(['remote', 'add', 'origin', upstream], 5000);
    await git(['fetch', '--quiet', '--filter=blob:none', '--depth=1', 'origin', frontierRevision], 240_000);
    await git(['sparse-checkout', 'set', '--cone', ...shared], 30_000);
    await git(['checkout', '--quiet', '--detach', frontierRevision], 240_000);
    await git(['lfs', 'pull', '--include', shared.map(item => item + '/**').join(',')], 240_000);
    if ((await readFile(join(temp, '.pumpkinversion'), 'utf8')).trim() !== pumpkinPin) throw new Error('Unexpected Pumpkin release pin');
    await rename(temp, cached);
    return cached;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const pumpkinConfig = (context: string) => `[docker]\ncontext = ${JSON.stringify(context)}\n\n[providers.local.docker]\n`;

async function verifyReference(record: string) {
  const outcome = JSON.parse(await readFile(join(record, 'outcome.json'), 'utf8'));
  const events = (await readFile(join(record, 'log.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const actions = events.flatMap(entry => entry.actions ?? []);
  const train = actions.find(action => action.kind === 'start_call' && action.grant === 'train');
  const final = actions.find(action => action.kind === 'start_final_call');
  const submission = outcome.agents?.find((agent: { role: string }) => agent.role === 'agent')?.submission;
  const returned = (job: number) => events.some(({ event }) => event?.job === job && event.kind === 'call_returned');
  if (outcome.state !== 'finished' || outcome.verdict?.kind !== 'returned' || outcome.usage?.model_requests !== 0 ||
      !submission?.finalized || !train || !final || !returned(train.job) || !returned(final.job) ||
      !final.selections?.some((item: { role: string; selection?: { digest?: string } }) =>
        item.role === 'agent' && item.selection?.digest === submission.payload?.digest)) {
    throw new Error(`The reference record does not establish completed no-model train and final: ${record}`);
  }
  return await judgeImages(record);
}

async function referenceRecord(source: string, state: FrontierPaths, home: string, signal: AbortSignal) {
  const runs = await mkdtemp(join(home, 'reference-'));
  const reference = new FrontierRun({ ...state, source }, runs);
  try {
    const result = await command('./pumpkin', ['run', frontierTask, '--arg', 'agent=reference', '--arg', 'deadline_seconds=360',
      '--config', state.config, '--runs', runs, '--wait', '--outcome'], {
      cwd: source, signal, timeoutMs: prepareTimeout, env: { ...process.env, XDG_CACHE_HOME: state.cache },
    });
    await writeFile(join(runs, 'launcher.log'), result.stdout + '\n' + result.stderr, { mode: 0o600 });
    requireSuccess(result, 'Official no-model reference self-check');
    for (const entry of await readdir(runs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const record = join(runs, entry.name);
      const judges = await verifyReference(record);
      return { record, judges };
    }
    throw new Error(`The reference record does not establish completed train and final: ${runs}`);
  } finally {
    if (await reference.close() !== 'complete') throw new Error(`Pumpkin reference cleanup is pending: ${runs}`);
  }
}

export async function prepareFrontier({ signal, progress, home = frontierHome() }: {
  signal: AbortSignal; progress: (message: string) => void; home?: string;
}) {
  const budget = frontierBudget();
  const resources = resourcePlan(budget);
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
  const local = await command('docker', ['context', 'show'], { timeoutMs: 5000, signal }).catch(() => undefined);
  const dockerContext = local?.code === 0 ? local.stdout.trim() : '';
  const validContext = /^[a-zA-Z0-9._-]+$/.test(dockerContext);
  check('docker-cli', validContext, validContext ? dockerContext : 'Install Docker CLI and select a local context.');
  const info = validContext ? await command('docker', ['--context', dockerContext, 'info', '--format',
    '{{.OSType}} {{.Architecture}} {{.NCPU}} {{.MemTotal}}'], { timeoutMs: 8000, signal }).catch(() => undefined) : undefined;
  const [os, arch, cpu, memory] = info?.stdout.trim().split(/\s+/) ?? [];
  check('docker-daemon', info?.code === 0 && os === 'linux' && ['x86_64', 'amd64'].includes(arch),
    info?.code === 0 ? `${os}/${arch}, ${cpu} CPUs, ${Math.floor(Number(memory) / GiB)} GiB` : 'Start Docker and verify daemon access with docker info.');
  const disk = await statfs(home);
  const diskGiB = disk.bavail * disk.bsize / GiB;
  check('resources', Math.min(availableParallelism(), Number(cpu)) >= resources.cpu &&
      Math.min(freemem(), Number(memory)) >= resources.memoryGiB * GiB && diskGiB >= resources.diskGiB && disk.ffree >= 25_000,
    `Plan: ${resources.cpu} CPUs, ${resources.memoryGiB} GiB RAM, ${resources.diskGiB} GiB disk and 25000 free inodes for the four-worker demo. Available disk: ${Math.floor(diskGiB)} GiB, ${disk.ffree} inodes.`);
  checks.push(...await checkKimiRoute(signal));
  try {
    const { sandbox, image } = defaultResearchConnection();
    const url = sandbox.lifecycleBaseUrl.replace(/\/$/, '') + '/sandboxes?page=1&pageSize=1';
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const [authenticated, anonymous] = await Promise.all([
      fetch(url, { redirect: 'error', signal: deadline, headers: { 'OPEN-SANDBOX-API-KEY': sandbox.apiKey ?? '' } }),
      fetch(url, { redirect: 'error', signal: deadline }),
    ]);
    const ok = Boolean(sandbox.apiKey && authenticated.ok && [401, 403].includes(anonymous.status) && sandbox.egressMode === 'dns+nft');
    await Promise.all([authenticated.body?.cancel(), anonymous.body?.cancel()]);
    check('opensandbox', ok, ok ? 'Authenticated Lifecycle endpoint.' : 'Configure an authenticated OpenSandbox with dns+nft egress and run anyswarm doctor.');
    const worker = validContext && await command('docker', ['--context', dockerContext, 'image', 'inspect', '--format', '{{.Id}}', image],
      { timeoutMs: 8000, signal }).catch(() => undefined);
    check('worker-image', !!worker && worker.code === 0,
      worker && worker.code === 0 ? worker.stdout.trim() : 'Select the prepared AnySwarm Worker image for this Docker daemon.');
  } catch (error) { check('opensandbox', false, `Check the existing endpoint with anyswarm doctor. ${(error as Error).name}`); }
  const report = { ok: false, benchmark: frontierRevision, pumpkin: pumpkinPin, budget, resources, checks, home, modelInference: 'not-attempted' as const };
  if (checks.some(row => !row.ok)) return report;
  signal.throwIfAborted();
  const state = paths(home, dockerContext);
  const lock = join(home, 'preparing');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('FrontierCS-2 preparation is already active. Inspect the preparing directory before retrying.'); });
  try {
    const source = await sourceAt(home, signal);
    const sourceDigest = await treeDigest(source);
    const current = await loadPrepared(home).catch(() => undefined);
    if (current?.saved.sourceDigest === sourceDigest && current.saved.dockerContext === dockerContext &&
        await readFile(join(current.saved.referenceRecord, 'outcome.json'), 'utf8').catch(() => '')) {
      const judges = await verifyReference(current.saved.referenceRecord);
      if (JSON.stringify(judges) !== JSON.stringify(current.saved.judges)) throw new Error('Prepared judge identity changed.');
      const cachedImage = await command('docker', ['--context', dockerContext, 'image', 'inspect', current.saved.bridgeImage, ...Object.values(judges)],
        { timeoutMs: 8000, signal });
      if (cachedImage.code === 0) return { ...report, ok: true, reused: true, prepared: current.saved };
    }
    await writeFile(state.config, pumpkinConfig(dockerContext), { mode: 0o600 });
    progress('Validating official FrontierCS-2 reference and building pinned judge images.');
    const reference = await referenceRecord(source, state, home, signal);
    await mkdir(state.source, { recursive: true, mode: 0o700 });
    for (const relative of pinFiles) await cp(join(source, relative), join(state.source, relative), { recursive: true });
    await installBridge(state.source);
    progress('Preparing the authorized AnySwarm submission role and checking its grants.');
    const bridgeRuns = await mkdtemp(join(home, 'bridge-check-'));
    const bridge = new FrontierRun(state, bridgeRuns);
    try {
      await bridge.start(120, signal, prepareTimeout);
      if (JSON.stringify(bridge.judges) !== JSON.stringify(reference.judges)) throw new Error('Submission bridge changed the official judge images');
    }
    finally {
      if (await bridge.close() !== 'complete') throw new Error(`Pumpkin submission role cleanup is pending: ${bridge.record}`);
    }
    const manifest: Prepared = { version: 2, revision: frontierRevision, pumpkin: pumpkinPin, sourceDigest,
      bridgeDigest: await treeDigest(state.source), bridgeImage: bridge.imageId!, dockerContext, budget, referenceRecord: reference.record, judges: reference.judges };
    const pending = join(lock, 'prepared.json');
    await writeFile(pending, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    await rename(pending, join(home, 'prepared.json'));
    return { ...report, ok: true, reused: false, prepared: manifest };
  } finally { await rm(lock, { recursive: true, force: true }); }
}
