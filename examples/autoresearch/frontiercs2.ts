import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { command, requireSuccess } from './process.js';

export const frontierRevision = '7e48965c7cef2a567c2669c8e2f10b06386289c9';
export const pumpkinPin = '2026-11-30 ca3ce7ae0da5616464b00ee7962aecac0fc0b38d a1bb9c633f1f700ea42bceb9cd9512f684e9063d3a8ae6c9485526a1dd68016f';
export const frontierTask = 'tasks/binary_fuse_filter/task.star';
export const submissionLimit = 1024 * 1024;
export const judgeTimeMs = 190_000;
export const frontierFinalTimeMs = 250_000;

export interface FrontierTaskContract {
  revision: string;
  pumpkin: string;
  id: string;
  trainCalls: number;
  trainSeconds: number;
  judgeSeconds: number;
  submissionBytes: number;
  judgeCpu: number;
  judgeMemoryGiB: number;
  bridgeCpu: number;
  bridgeMemoryGiB: number;
}

const binaryFuseFilter = { id: 'binary_fuse_filter', trainCalls: 100, trainSeconds: 12_000, judgeSeconds: 180,
  submissionBytes: submissionLimit, judgeCpu: 2, judgeMemoryGiB: 4, bridgeCpu: 2, bridgeMemoryGiB: 4 };
export const defaultFrontierTask = { ...binaryFuseFilter, revision: frontierRevision, pumpkin: pumpkinPin } satisfies FrontierTaskContract;

export const frontierComparisonTasks = Object.freeze({
  binary_fuse_filter: binaryFuseFilter,
  babble_anti_unification: { id: 'babble_anti_unification', trainCalls: 100, trainSeconds: 1800, judgeSeconds: 600,
    submissionBytes: 256 * 1024, judgeCpu: 2, judgeMemoryGiB: 2, bridgeCpu: 2, bridgeMemoryGiB: 8 },
  parallel_dbscan: { id: 'parallel_dbscan', trainCalls: 100, trainSeconds: 24_000, judgeSeconds: 600,
    submissionBytes: 280 * 1024, judgeCpu: 8, judgeMemoryGiB: 4, bridgeCpu: 8, bridgeMemoryGiB: 4 },
  bbq_packet_scheduling: { id: 'bbq_packet_scheduling', trainCalls: 100, trainSeconds: 60_000, judgeSeconds: 1800,
    submissionBytes: 8 * 1024 ** 2, judgeCpu: 2, judgeMemoryGiB: 4, bridgeCpu: 2, bridgeMemoryGiB: 4 },
});

export type FrontierComparisonTask = keyof typeof frontierComparisonTasks;

export function frontierTaskContract(task?: FrontierComparisonTask): FrontierTaskContract {
  if (task === undefined) return defaultFrontierTask;
  if (!Object.hasOwn(frontierComparisonTasks, task)) throw new TypeError('Unknown pinned FrontierCS-2 task');
  return { ...frontierComparisonTasks[task], revision: 'b601e92127c2f44675baf0a970824660006d30a7',
    pumpkin: '2026-12-08 63695b17082985cbb05bd8997a35c40afe602e8a b609a0429a8a95dc64bf119ebc8c0237ce770a5f0f7a72bd11c9572d21468912' };
}

export const frontierTaskFile = (task: FrontierTaskContract) => `tasks/${task.id}/task.star`;
export const frontierTrainTime = (task: FrontierTaskContract) => task.judgeSeconds * 1000 + 10_000;
export const frontierFinalTime = (task: FrontierTaskContract) => task.judgeSeconds * 1000 + 70_000;

export async function preparePumpkin(source: string, cache: string, signal: AbortSignal, task = defaultFrontierTask) {
  await mkdir(cache, { recursive: true, mode: 0o700 });
  // The pinned launcher extracts with the caller's umask. Only the bootstrap
  // needs 022; prepare and the official evaluation keep the operator's umask.
  requireSuccess(await command('/bin/sh', ['-c', 'umask 022; exec ./pumpkin --version'], {
    cwd: source, env: { ...process.env, XDG_CACHE_HOME: cache }, timeoutMs: 240_000, signal,
  }), 'Initialize pinned Pumpkin tools');
  // Repair a cache populated by an earlier prepare under a restrictive umask.
  const checksum = task.pumpkin.split(' ')[2];
  const binary = await open(join(cache, 'pumpkin', checksum, 'bin', 'sandboxd'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await binary.stat();
    if (!info.isFile()) throw new Error('The pinned Pumpkin sandboxd is not a regular file');
    if ((info.mode & 0o111) !== 0o111) await binary.chmod((info.mode & 0o777) | 0o111);
  } finally { await binary.close(); }
}

export function digest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function frontierSubmission(patch: Uint8Array, limit = submissionLimit): Buffer {
  const bytes = Math.ceil(patch.byteLength / 512) * 512 + 512 * 3;
  if (!patch.byteLength || bytes > limit) throw new Error('Patch exceeds the FrontierCS-2 submission limit or is empty');
  const archive = Buffer.alloc(bytes);
  archive.write('payload/solution.patch');
  archive.write('0000644\0', 100);
  archive.write('0000000\0', 108);
  archive.write('0000000\0', 116);
  archive.write(patch.byteLength.toString(8).padStart(11, '0') + '\0', 124);
  archive.write('00000000000\0', 136);
  archive.fill(32, 148, 156);
  archive.write('0', 156);
  archive.write('ustar\0' + '00', 257);
  let checksum = 0;
  for (const byte of archive.subarray(0, 512)) checksum += byte;
  archive.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  archive.set(patch, 512);
  return archive;
}

function replaceOnce(source: string, needle: string, replacement: string) {
  const first = source.indexOf(needle);
  if (first < 0 || source.indexOf(needle, first + needle.length) >= 0) throw new Error('Unexpected pinned FrontierCS-2 workflow');
  return source.replace(needle, replacement);
}

export const bridgeDockerfile = 'FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852\n';

export function bridgeWorkflow(source: string): string {
  return replaceOnce(source, '    elif AGENT == "reference":', `    elif AGENT == "anyswarm":
        agent_role = {
            "name": "agent",
            "image": image("Dockerfile", context = "//lib/anyswarm-bridge"),
            "user": AGENT_USER,
            "needs": agent,
            "runtime": {"agent": {
                "command": {"argv": ["/bin/sh", "-c", "while :; do sleep 1; done"], "cwd": "/pumpkin"},
                "finalize_grace_seconds": 1,
            }},
        }
    elif AGENT == "reference":`);
}

interface PumpkinReply {
  kind?: string;
  job?: number;
  state?: string;
  returned?: Record<string, unknown>;
  result?: { state?: string };
  message?: string;
  busy?: boolean;
  failure?: unknown;
}

interface Submission {
  payload: { digest: string; size: number };
  finalized: boolean;
}

interface Outcome {
  state?: string;
  agents?: { role: string; submission: Submission | null }[];
  verdict?: { kind: string; result?: { values: { name: string; value: unknown }[] } };
  usage?: unknown;
  driver?: unknown;
}

export type JudgeImages = { train_judge: string; final_judge: string };

export async function judgeImages(record: string): Promise<JudgeImages> {
  const ir = JSON.parse(await readFile(join(record, 'ir.json'), 'utf8'));
  function image(name: string): string {
    const roles = ir.roles?.filter((role: { name: string }) => role.name === name);
    const id = roles?.[0]?.image;
    if (roles?.length !== 1 || typeof id !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(id)) {
      throw new Error(`Cannot establish pinned Pumpkin image for ${name}`);
    }
    return id;
  }
  return { train_judge: image('train_judge'), final_judge: image('final_judge') };
}

export function frontierValidFinalSummary(task: string, summary: unknown): boolean {
  switch (task) {
    case 'babble_anti_unification': return summary === 'valid benchmark run; higher is better';
    case 'parallel_dbscan': return summary === 'exact result accepted; paired performance measured';
    case 'bbq_packet_scheduling': return summary === 'CPU cycle and clock-period evaluation complete';
    default: return typeof summary === 'string' && (summary === 'strict PASS' || summary.startsWith('valid;'));
  }
}

export async function bbqFinalCorrectness(record: string, job: number, payloadDigest: string, signal: AbortSignal) {
  const archive = join(record, 'jobs', String(job), 'out', 'evidence', 'evidence.tar.zst');
  const bytes = requireSuccess(await command('tar', ['--zstd', '-xOf', archive, 'metrics.json'], {
    timeoutMs: 5000, signal,
  }), 'Read official BBQ correctness evidence');
  const evidence = JSON.parse(bytes);
  const resources = evidence.metrics?.resource_diagnostics;
  const workloads = evidence.metrics?.beat_spec_workload_passes;
  if (evidence.mode !== 'eval' || evidence.payload_sha256 !== payloadDigest || !resources?.reference || !resources.candidate ||
      !Array.isArray(workloads) || !workloads.length || workloads.some(row => typeof row.workload !== 'string' || !Object.hasOwn(resources.reference, row.workload))) {
    throw new Error('Cannot associate BBQ correctness evidence with the submitted payload and official workloads');
  }
  return workloads.every(row => Object.hasOwn(resources.candidate, row.workload));
}

const runId = /^\d{8}-\d{6}-[a-f0-9]{8}$/;

export interface FrontierPaths {
  source: string;
  config: string;
  dockerContext: string;
  cache: string;
  task?: FrontierTaskContract;
  containerd?: { socket: string; namespace: string; buildkit: string };
}

export class FrontierRun {
  id?: string;
  container?: string;
  imageId?: string;
  judges?: JudgeImages;
  grants?: { trainCalls: number; trainCumulativeSeconds: number; judgeSeconds: number; callTimeoutSeconds: number; maxBytes: number };
  cleanupEvidence: { status: 'complete' | 'pending'; runIds: string[]; pendingContainers: string[] } =
    { status: 'pending', runIds: [], pendingContainers: [] };
  private closed = false;

  constructor(readonly paths: FrontierPaths, readonly runs: string) {}

  private get task() { return this.paths.task ?? defaultFrontierTask; }

  private pumpkin(args: string[], timeoutMs: number, signal?: AbortSignal) {
    return command('./pumpkin', args, { cwd: this.paths.source, env: { ...process.env, XDG_CACHE_HOME: this.paths.cache }, timeoutMs, signal });
  }

  private docker(args: string[], timeoutMs: number, signal?: AbortSignal, input?: Uint8Array) {
    return command('docker', ['--context', this.paths.dockerContext, ...args], { timeoutMs, signal, input });
  }

  private ctr(args: string[], timeoutMs: number, signal?: AbortSignal, input?: Uint8Array) {
    const { socket, namespace } = this.paths.containerd!;
    return command('ctr', ['--address', socket, '--namespace', namespace, ...args], { timeoutMs, signal, input });
  }

  private exec(args: string[], timeoutMs: number, signal: AbortSignal, input?: Uint8Array) {
    if (this.paths.containerd) {
      return this.ctr(['tasks', 'exec', '--exec-id', randomUUID(), '--fifo-dir', this.runs, '--cwd', '/pumpkin',
        this.container!, ...args], timeoutMs, signal, input);
    }
    return this.docker(['exec', ...(input ? ['-i'] : []), this.container!, ...args], timeoutMs, signal, input);
  }

  private inventory(id: string, agentOnly: boolean, signal?: AbortSignal) {
    if (this.paths.containerd) {
      return this.ctr(['containers', 'ls', '-q', `labels."pumpkin.run"==${id}${agentOnly ? ',labels."pumpkin.role"==agent' : ''}`], 5000, signal);
    }
    return this.docker(['container', 'ls', ...(agentOnly ? [] : ['-a']), '--no-trunc', '--filter', `label=pumpkin.run=${id}`,
      ...(agentOnly ? ['--filter', 'label=pumpkin.role=agent'] : []), '--format', '{{.ID}}'], 5000, signal);
  }

  get record() { return this.id ? join(this.runs, this.id) : undefined; }

  async start(seconds: number, signal: AbortSignal, timeoutMs = 360_000, maxEvaluations = 1): Promise<void> {
    await mkdir(this.runs, { recursive: true, mode: 0o700 });
    const start = await this.pumpkin(['run', frontierTaskFile(this.task), '--arg', 'agent=anyswarm', '--arg', `deadline_seconds=${seconds}`,
      '--config', this.paths.config, '--runs', this.runs], timeoutMs, signal);
    const id = requireSuccess(start, 'Start official Pumpkin workflow').split(/\s+/)[0];
    if (!runId.test(id)) throw new Error('Pumpkin returned an invalid run ID');
    this.id = id;
    const started = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    while (!this.container) {
      const result = await this.inventory(id, true, started);
      const ids = requireSuccess(result, 'Find the official agent role').split(/\s+/).filter(Boolean);
      const expected = this.paths.containerd ? ids[0] === `${id}.agent-0` : /^[a-f0-9]{64}$/.test(ids[0]);
      if (ids.length > 1 || (ids.length && !expected)) throw new Error('Ambiguous Pumpkin agent container');
      this.container = ids[0];
      if (!this.container) await delay(250, undefined, { signal: started });
    }
    const record = this.record!;
    this.judges = await judgeImages(record);
    const ir = JSON.parse(await readFile(join(record, 'ir.json'), 'utf8'));
    const role = ir.roles?.find((role: { name: string }) => role.name === 'agent');
    if (this.paths.containerd) {
      const info = JSON.parse(requireSuccess(await this.ctr(['containers', 'info', this.container], 5000, started), 'Inspect bridge container'));
      const images = requireSuccess(await this.ctr(['images', 'ls', `name==${info.Image}`], 5000, started), 'Inspect bridge image');
      this.imageId = images.split('\n')[1]?.split(/\s+/)[2];
      if (this.imageId !== role?.image) throw new Error('The running bridge does not match its official image digest');
      while (true) {
        const tasks = requireSuccess(await this.ctr(['tasks', 'ls'], 5000, started), 'Check the Pumpkin bridge task');
        if (tasks.split('\n').some(row => {
          const [id, , status] = row.trim().split(/\s+/);
          return id === this.container && status === 'RUNNING';
        })) break;
        await delay(250, undefined, { signal: started });
      }
    } else {
      this.imageId = requireSuccess(await this.docker(['inspect', '--format', '{{.Image}}', this.container], 5_000, started), 'Inspect bridge image');
    }
    const grantTrain = role?.runtime?.agent?.grants?.find((grant: { name: string }) => grant.name === 'train');
    const grantFinal = role?.runtime?.agent?.grants?.find((grant: { name: string }) => grant.name === 'final');
    const { trainCalls, trainSeconds, judgeSeconds, submissionBytes } = this.task;
    const callTimeoutSeconds = judgeSeconds + Math.ceil((submissionBytes + 1024 ** 2) / 15_000_000);
    if (grantTrain?.job?.target !== 'train_judge' || grantTrain.job.calls !== trainCalls || maxEvaluations > trainCalls ||
        grantTrain.job.cumulative_seconds !== trainSeconds || grantTrain.job.call_timeout_seconds !== callTimeoutSeconds ||
        grantTrain.job.payload_max_bytes !== submissionBytes || grantFinal?.now?.payload_max_bytes !== submissionBytes ||
        grantFinal.now.body?.arguments?.finalize?.type !== 'bool' || ir.final?.target !== undefined && ir.final.target !== 'final_judge') {
      throw new Error('The Pumpkin role does not authorize the requested train budget or the pinned judge limits');
    }
    this.grants = { trainCalls: grantTrain.job.calls, trainCumulativeSeconds: grantTrain.job.cumulative_seconds,
      judgeSeconds, callTimeoutSeconds, maxBytes: submissionBytes };
    const grants = await this.exec(['/bin/sh', '-eu', '-c',
      'test -w /pumpkin; exec /.pumpkin/bin/sandboxctl ops'], 5_000, started);
    const ops = JSON.parse(requireSuccess(grants, 'Check official Pumpkin grants and submission scratch space'));
    if (ops.kind !== 'ops') throw new Error('The Pumpkin role has no official grants');
  }

  private async call(name: 'train' | 'final', bytes: Uint8Array, signal: AbortSignal): Promise<PumpkinReply> {
    if (!this.container || this.closed) throw new Error('Pumpkin submission role is unavailable');
    const result = await this.exec(['/bin/sh', '-eu', '-c',
      'umask 077; file="/pumpkin/$1.tar"; shift; trap \'rm -f -- "$file"\' EXIT; cat > "$file"; name="$1"; shift; /.pumpkin/bin/sandboxctl call "$name" "$file" "$@"',
      'anyswarm-submit', randomUUID(), name, ...(name === 'final' ? ['--arg', 'finalize=true'] : [])], 15_000, signal, bytes);
    if (!result.stdout.trim()) {
      throw new Error(`Official ${name} admission is unknown: ${result.stderr.trim().slice(-320) || `exit ${result.code}`}`);
    }
    return JSON.parse(result.stdout) as PumpkinReply;
  }

  async train(bytes: Uint8Array, signal: AbortSignal, onAdmission: (job: number) => void) {
    const reply = await this.call('train', bytes, signal);
    if (reply.kind === 'refused') {
      if (this.paths.containerd && !reply.busy && /^`train` has no (calls left|call time left) of the /.test(reply.message ?? '')) {
        return { returned: { failure: reply.message }, quotaExhausted: true as const };
      }
      throw new Error(reply.message ?? 'Official train refused the candidate');
    }
    if (reply.kind !== 'call' || !Number.isSafeInteger(reply.job)) throw new Error('Official train admission is unknown');
    const job = reply.job!;
    onAdmission(job);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(frontierTrainTime(this.task))]);
    while (true) {
      const reply = await this.exec(['/.pumpkin/bin/sandboxctl', 'status', String(job)], 5_000, deadline);
      const state = JSON.parse(reply.stdout) as PumpkinReply;
      if (state.kind !== 'status' || state.job !== job) throw new Error('Official train status is unknown');
      if (state.state === 'completed' && state.returned) {
        const payload = { digest: `sha256:${digest(bytes)}`, size: bytes.byteLength };
        // A score can be available while Pumpkin is still releasing the job's
        // sandbox. The next admission is safe only after the recorded teardown.
        while (true) {
          const log = await readFile(join(this.record!, 'log.jsonl'), { encoding: 'utf8', signal: deadline });
          const lines = log.split('\n');
          lines.pop(); // The last line may still be in flight.
          const entries = lines.map(line => JSON.parse(line));
          const action = entries.flatMap(entry => entry.actions ?? [])
            .find(entry => entry.kind === 'start_call' && entry.grant === 'train' && entry.job === job);
          if (action?.payload?.digest !== payload.digest || action.payload.size !== payload.size) {
            throw new Error('Official train result does not match the submitted payload');
          }
          if (entries.some(({ event }) => event?.kind === 'call_torn_down' && event.job === job)) {
            return { job, returned: state.returned, payload };
          }
          await delay(250, undefined, { signal: deadline });
        }
      }
      if (state.state === 'errored') throw new Error(`Official train job ${job} failed`);
      if (state.state !== 'queued' && state.state !== 'running') throw new Error(`Official train job ${job} has an unknown status`);
      await delay(750, undefined, { signal: deadline });
    }
  }

  async finish(bytes: Uint8Array, signal: AbortSignal) {
    const sha256 = digest(bytes);
    const reply = await this.call('final', bytes, signal).catch(() => undefined);
    if (reply?.kind === 'refused') throw new Error(reply.message ?? 'Official final refused the candidate');
    // A missing acknowledgement may still have stored and locked the payload. Verify
    // the authoritative outcome against the immutable payload before crediting it.
    const { outcome, record } = await this.outcome(signal);
    const submission = outcome.agents?.find(agent => agent.role === 'agent')?.submission;
    if (outcome.state !== 'finished' || outcome.verdict?.kind !== 'returned' ||
        submission?.payload?.digest !== `sha256:${sha256}` || submission.payload.size !== bytes.byteLength || !submission.finalized) {
      throw new Error('Official final result could not be associated with the selected candidate');
    }
    let correctness: boolean | undefined;
    const summary = outcome.verdict.result?.values.find(row => row.name === 'summary')?.value;
    if (this.task.id === 'bbq_packet_scheduling' && frontierValidFinalSummary(this.task.id, summary)) {
      const log = (await readFile(join(record, 'log.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      const final = log.flatMap(entry => entry.actions ?? []).find(action => action.kind === 'start_final_call');
      if (!Number.isSafeInteger(final?.job)) throw new Error('Missing official BBQ final job');
      correctness = await bbqFinalCorrectness(record, final.job, submission.payload.digest, signal);
    }
    return { record, submission, verdict: outcome.verdict, usage: outcome.usage ?? null, driver: outcome.driver ?? null,
      ...(correctness === undefined ? {} : { correctness }) };
  }

  async outcome(signal: AbortSignal) {
    const record = this.record;
    if (!record) throw new Error('There is no official Pumpkin run');
    await this.pumpkin(['wait', '--runs', this.runs, '--outcome', this.id!], frontierFinalTime(this.task), signal);
    const outcome = JSON.parse(await readFile(join(record, 'outcome.json'), 'utf8')) as Outcome;
    this.closed = outcome.state === 'finished';
    return { outcome, record };
  }

  async close(): Promise<'complete' | 'pending'> {
    this.cleanupEvidence = { status: 'pending', runIds: [], pendingContainers: [] };
    try {
      const ids = this.id ? [this.id] : (await readdir(this.runs, { withFileTypes: true }).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      })).filter(entry => entry.isDirectory() && runId.test(entry.name)).map(entry => entry.name);
      this.cleanupEvidence.runIds = ids;
      let confirmed = true;
      for (const id of ids) {
        const finished = this.closed || await readFile(join(this.runs, id, 'outcome.json'), 'utf8')
          .then(raw => JSON.parse(raw).state === 'finished').catch(() => false);
        const cancelled = finished || (await this.pumpkin(['cancel', '--runs', this.runs, id], 20_000).catch(() => undefined))?.code === 0;
        const remaining = await this.inventory(id, false)
          .catch(() => undefined);
        if (!cancelled || remaining?.code !== 0) confirmed = false;
        if (remaining?.code === 0) this.cleanupEvidence.pendingContainers.push(...remaining.stdout.trim().split('\n').filter(Boolean));
      }
      if (confirmed && !this.cleanupEvidence.pendingContainers.length) this.cleanupEvidence.status = 'complete';
      return this.cleanupEvidence.status;
    } catch { return 'pending'; }
  }
}

export async function installBridge(source: string) {
  const file = join(source, 'lib', 'fcs.star');
  const original = await readFile(file, 'utf8');
  const role = join(source, 'lib', 'anyswarm-bridge');
  await mkdir(role, { recursive: true, mode: 0o700 });
  await writeFile(join(role, 'Dockerfile'), bridgeDockerfile);
  await writeFile(file, bridgeWorkflow(original));
}
