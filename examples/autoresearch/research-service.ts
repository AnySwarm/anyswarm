import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inProcessService, type JsonValue, type Runtime, type ServiceInterface } from '@anyswarm/core';

export const candidatePath = '.anyswarm-candidate.patch';
export const defaultMaxPatchBytes = 1024 * 1024 - 1536;
const patchChunk = 24 * 1024;
const maxMutations = 16_384;

export interface Evaluation {
  valid: boolean;
  score: number | null;
  feedback: JsonValue;
  payload?: { digest: string; size: number };
  quotaExhausted?: true;
}

export type FinalEvaluation = {
  status: 'valid' | 'rejected' | 'unknown';
  score: number | null;
  meetsObjective: boolean | null;
  evidence: JsonValue;
};

export function readFinalEvaluation(value: JsonValue): FinalEvaluation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !['valid', 'rejected', 'unknown'].includes(value.status as string) ||
      (value.score !== null && (typeof value.score !== 'number' || !Number.isFinite(value.score))) ||
      (value.meetsObjective !== null && typeof value.meetsObjective !== 'boolean') ||
      value.evidence === undefined) return undefined;
  return value as FinalEvaluation;
}

export interface Evaluator {
  start?(directory: string, signal: AbortSignal): Promise<void>;
  close?(): Promise<'complete' | 'pending'>;
  evidence?(): JsonValue;
  train(candidate: Buffer, signal: AbortSignal, admitted: (reference: string | number) => void): Promise<Evaluation>;
  final(candidate: Buffer, signal: AbortSignal): Promise<FinalEvaluation | JsonValue>;
}

export interface Candidate {
  id: string;
  agentId: string;
  sha256: string;
  bytes: number;
  summary: string;
  basedOn: string | null;
  path: string;
  state: 'queued' | 'evaluating' | 'scored' | 'invalid' | 'unknown' | 'cancelled';
  officialJob?: string | number;
  evaluation?: Evaluation;
}

interface ResearchEvent {
  seq: number;
  at: string;
  type: 'research';
  operation: string;
  agentId?: string;
  to?: string;
  detail?: string;
  candidate?: string;
  basedOn?: string;
  sha256?: string;
  basedOnSha256?: string;
  score?: number | null;
  officialJob?: string | number;
  payloadDigest?: string;
  bytes?: number;
  label?: string;
}

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const object = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const identifier = text(200);
const summary = text(400);
const candidateId = { type: 'string', pattern: '^candidate-[0-9]+$' };

const researchInterface: ServiceInterface = {
  description: 'One team’s shared research directions, peer messages, candidate patches and trusted train results.',
  operations: {
    board: { description: 'See the team’s current directions, messages, candidates and train scores.', sideEffect: 'read' },
    claim: { description: 'Announce the research direction you are taking.', inputSchema: object({ direction: summary }, ['direction']), idempotent: true },
    publish: { description: 'Share a finding or a peer candidate review.', inputSchema: object({
      kind: { enum: ['finding', 'review'] }, summary, candidate: candidateId,
    }, ['kind', 'summary']), idempotent: true },
    message: { description: 'Send a short research message to another peer.', inputSchema: object({ peer: identifier, summary }, ['peer', 'summary']), idempotent: true },
    submit: { description: `Queue the exact patch saved at ${candidatePath} for trusted evaluation. Optionally reference a peer candidate you built on.`,
      inputSchema: object({ summary, basedOn: candidateId }, ['summary']), idempotent: true },
    read_patch: { description: 'Read a peer candidate patch segment by byte offset. Decode base64 and use nextOffset until it is null.', sideEffect: 'read',
      inputSchema: object({ candidate: candidateId, offset: { type: 'integer', minimum: 0 } }, ['candidate', 'offset']) },
  },
};
export const researchOperations = Object.keys(researchInterface.operations);

function validScore(result: Evaluation) {
  return result.valid && typeof result.score === 'number' && Number.isFinite(result.score);
}

export function createResearch(options: {
  outputDir: string;
  direction: 'max' | 'min';
  maxEvaluations: number;
  maxPatchBytes?: number;
  targetScore?: number;
  deadlineAt: number;
  evaluationTimeoutMs: number;
  signal: AbortSignal;
  trainSignal?: AbortSignal;
  acquireJudge?: (signal: AbortSignal) => Promise<() => void>;
  evaluator: Evaluator;
  traceEvent: (event: ResearchEvent) => void;
  statusChanged: () => void;
  stopWork?: (reason: string) => void;
  readPatch: (agentId: string, requestId: string) => Promise<Buffer>;
}) {
  const events: ResearchEvent[] = [];
  const peers = new Map<string, string>();
  const candidates = new Map<string, Candidate>();
  const known = new Map<string, Candidate>();
  const patches = new Map<string, Buffer>();
  const reads = new Map<string, Map<string, number>>();
  const claims = new Map<string, string>();
  let best: Candidate | undefined;
  let reserved = 0;
  let officialQuotaExhausted = false;
  let nextCandidate = 0;
  let storing = Promise.resolve();
  const mutations = new Map<string, { fingerprint: string; receipt: Promise<JsonValue> }>();
  let closed = false;
  let stopReason: string | undefined;
  let queue = Promise.resolve();
  const project = (record: unknown) => record as JsonValue;
  const reached = (score: number, target: number) => options.direction === 'max' ? score >= target : score <= target;
  function event(operation: string, data: Omit<ResearchEvent, 'operation' | 'seq' | 'at' | 'type'> = {}) {
    const candidate = data.candidate && candidates.get(data.candidate);
    const entry = { ...(candidate ? { sha256: candidate.sha256 } : {}), ...data, seq: events.length + 1, at: new Date().toISOString(), type: 'research' as const, operation };
    events.push(entry);
    options.traceEvent(entry);
    options.statusChanged();
  }
  function admit() {
    if (closed || stopReason || options.signal.aborted || Date.now() >= options.deadlineAt) throw new Error('Research admissions are closed');
  }
  type Handler = Parameters<typeof inProcessService>[1][string];
  function mutation(operation: string, handler: Handler): Handler {
    return (input, context) => {
      context.assertAuthorized();
      const key = JSON.stringify([context.caller.agentId, context.envelope.operation_id]);
      const payload = input as Record<string, JsonValue>;
      const fingerprint = JSON.stringify([operation, Object.entries(payload).sort(([left], [right]) => left.localeCompare(right))]);
      const entry = mutations.get(key);
      if (entry) {
        if (entry.fingerprint !== fingerprint) throw new Error('Operation ID already identifies a different research action');
        return entry.receipt;
      }
      if (mutations.size >= maxMutations) throw new Error('Research mutation receipt limit reached');
      const receipt = Promise.resolve().then(() => handler(input, context));
      mutations.set(key, { fingerprint, receipt });
      return receipt;
    };
  }
  function state() {
    return {
      peers: [...peers].map(([agentId, label]) => ({ agentId, label })),
      best: best ? { id: best.id, score: best.evaluation?.score, author: peers.get(best.agentId) } : null,
      budget: { evaluations: reserved, maxEvaluations: options.maxEvaluations, deadlineAt: options.deadlineAt,
        ...(officialQuotaExhausted ? { officialQuotaExhausted } : {}) },
      recent: events.slice(-12).map(entry => ({ ...entry, peer: entry.agentId ? peers.get(entry.agentId) : 'host' })),
    };
  }
  function readEntirePatch(agentId: string, id: string) {
    const bytes = patches.get(id);
    return bytes !== undefined && reads.get(agentId)?.get(id) === bytes.length;
  }
  async function evaluate(candidate: Candidate, bytes: Buffer) {
    const stopped = () => closed || stopReason || officialQuotaExhausted || options.signal.aborted || Date.now() >= options.deadlineAt;
    const cancel = () => {
      candidate.state = 'cancelled';
      event('candidate.cancelled', { agentId: candidate.agentId, candidate: candidate.id });
    };
    if (stopped()) return cancel();
    let release: (() => void) | undefined;
    try {
      if (options.acquireJudge) {
        event('train.waiting', { agentId: candidate.agentId, candidate: candidate.id });
        release = await options.acquireJudge(options.signal).catch(error => {
          if (!stopped()) throw error;
          return undefined;
        });
        if (stopped()) { release?.(); return cancel(); }
      }
      candidate.state = 'evaluating';
      event('train.started', { agentId: candidate.agentId, candidate: candidate.id });
      const signal = AbortSignal.any([options.trainSignal ?? options.signal, AbortSignal.timeout(options.evaluationTimeoutMs)]);
      const evaluation = await withDeadline(signal, () => options.evaluator.train(Buffer.from(bytes), signal, reference => {
        if (signal.aborted || candidate.state !== 'evaluating') return;
        candidate.officialJob = reference;
        event('train.admitted', { agentId: candidate.agentId, candidate: candidate.id, officialJob: reference });
      }));
      release?.();
      candidate.evaluation = evaluation;
      if (evaluation.quotaExhausted && candidate.officialJob === undefined) {
        officialQuotaExhausted = true;
        candidate.state = 'cancelled';
        event('train.quota-exhausted', { agentId: candidate.agentId, candidate: candidate.id });
        return;
      }
      candidate.state = validScore(evaluation) ? 'scored' : 'invalid';
      event('train.returned', { agentId: candidate.agentId, candidate: candidate.id, score: evaluation.score,
        officialJob: candidate.officialJob, payloadDigest: evaluation.payload?.digest });
      if (validScore(evaluation) && (!best || (evaluation.score !== best.evaluation!.score && reached(evaluation.score!, best.evaluation!.score!)))) {
        best = candidate;
        event('candidate.best', { agentId: candidate.agentId, candidate: candidate.id, score: evaluation.score });
      }
      if (best && options.targetScore !== undefined && reached(best.evaluation!.score!, options.targetScore)) {
        stopReason = 'target-reached';
        options.stopWork?.(stopReason);
      }
    } catch (error) {
      candidate.state = 'unknown';
      stopReason = 'train-outcome-unknown';
      event('train.unknown', { agentId: candidate.agentId, candidate: candidate.id, detail: error instanceof Error ? error.message.slice(0, 320) : 'Evaluation failed' });
      options.stopWork?.(stopReason);
    }
  }
  const service = inProcessService(researchInterface, {
    board: (_, { caller, assertAuthorized }) => {
      assertAuthorized();
      return project({
        ...state(), recent: events.filter(entry => !entry.to || entry.to === caller.agentId || entry.agentId === caller.agentId).slice(-12),
        claims: [...claims].slice(-32).map(([direction, agentId]) => ({ direction, agentId })),
        candidates: [...candidates.values()].slice(-8).map(({ path: _, ...candidate }) => candidate),
      });
    },
    claim: mutation('claim', (input, { caller, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const direction = (input as { direction: string }).direction.trim();
      if (!direction) throw new Error('Provide a research direction');
      const key = direction.toLowerCase();
      const current = claims.get(key);
      if (current) return { claimed: current === caller.agentId, agentId: current };
      claims.set(key, caller.agentId);
      event('peer.claim', { agentId: caller.agentId, detail: direction });
      return { claimed: true, agentId: caller.agentId };
    }),
    publish: mutation('publish', (input, { caller, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { kind, summary, candidate } = input as { kind: 'finding' | 'review'; summary: string; candidate?: string };
      const reviewed = candidate === undefined ? undefined : candidates.get(candidate);
      if (candidate !== undefined && !reviewed) throw new Error('Candidate does not exist');
      if (kind === 'review' && (!reviewed || reviewed.agentId === caller.agentId || !readEntirePatch(caller.agentId, reviewed.id))) {
        throw new Error('Read the other peer’s candidate before reviewing it');
      }
      event(`peer.${kind}`, { agentId: caller.agentId, detail: summary,
        ...(reviewed ? { candidate: reviewed.id, sha256: reviewed.sha256 } : {}) });
      return { published: true };
    }),
    message: mutation('message', (input, { caller, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { peer, summary } = input as { peer: string; summary: string };
      if (peer === caller.agentId || !peers.has(peer)) throw new Error('Peer does not belong to this Run');
      event('peer.message', { agentId: caller.agentId, to: peer, detail: summary });
      return { sent: true };
    }),
    read_patch: (input, { caller, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { candidate, offset } = input as { candidate: string; offset: number };
      const bytes = patches.get(candidate);
      if (!bytes || offset >= bytes.length) throw new Error('Candidate or patch offset does not exist');
      let progress = reads.get(caller.agentId);
      if (!progress) reads.set(caller.agentId, progress = new Map());
      const received = progress.get(candidate) ?? 0;
      if (offset > received) throw new Error('Read the patch in order, starting at offset 0');
      const start = offset;
      const end = Math.min(bytes.length, start + patchChunk);
      const sha256 = candidates.get(candidate)!.sha256;
      if (end > received) {
        progress.set(candidate, end);
        if (end === bytes.length) event('peer.read-patch', { agentId: caller.agentId, candidate, sha256, to: caller.agentId });
      }
      return { candidate, sha256, data: bytes.subarray(start, end).toString('base64'), nextOffset: end < bytes.length ? end : null };
    },
    submit: mutation('submit', async (input, { caller, envelope, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { summary, basedOn } = input as { summary: string; basedOn?: string };
      const parent = basedOn ? candidates.get(basedOn) : undefined;
      if (basedOn && (!parent || parent.agentId === caller.agentId || !readEntirePatch(caller.agentId, basedOn))) {
        throw new Error('Read the referenced peer candidate before building on it');
      }
      const bytes = await options.readPatch(caller.agentId, envelope.operation_id);
      if (!bytes.length || bytes.length > (options.maxPatchBytes ?? defaultMaxPatchBytes)) {
        throw new Error('Candidate patch is empty or exceeds the size limit');
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      // Serialize the host file commit and quota admission, once the private
      // workspace snapshot is available. No duplicate can observe a half write.
      const result = storing.then(async () => {
        assertAuthorized();
        admit();
        const previous = known.get(sha256);
        if (previous) return { candidate: previous.id, status: previous.state, duplicate: true, sha256 };
        if (officialQuotaExhausted || reserved >= options.maxEvaluations) throw new Error('Shared evaluation budget is exhausted');
        const id = `candidate-${++nextCandidate}`;
        const path = join(options.outputDir, 'candidates', `${id}.patch`);
        const candidate: Candidate = { id, agentId: caller.agentId, summary, basedOn: basedOn ?? null, path,
          sha256, bytes: bytes.length, state: 'queued' };
        await mkdir(join(options.outputDir, 'candidates'), { recursive: true, mode: 0o700 });
        await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
        try {
          assertAuthorized();
          admit();
          if (officialQuotaExhausted) throw new Error('Official evaluation budget is exhausted');
        } catch (error) {
          await unlink(path);
          throw error;
        }
        reserved++;
        known.set(sha256, candidate);
        patches.set(id, bytes);
        candidates.set(id, candidate);
        event(parent ? 'candidate.built-on' : 'candidate.queued', { agentId: caller.agentId, candidate: id, sha256, bytes: bytes.length, detail: summary,
          ...(parent ? { basedOn, basedOnSha256: parent.sha256 } : {}) });
        queue = queue.then(() => evaluate(candidate, bytes));
        return { candidate: id, status: 'queued', duplicate: false, sha256 };
      });
      storing = result.then(() => {}, () => {});
      return result;
    }),
  }, {
    readState: () => ({
      state: project(state()), capturedAt: new Date().toISOString(), revision: String(events.length),
      presentation: {
        summary: [{ label: 'Best', path: '/best/id' }, { label: 'Score', path: '/best/score' },
          { label: 'Evaluations queued', path: '/budget/evaluations' }, { label: 'Evaluation limit', path: '/budget/maxEvaluations' }],
        tables: [{ title: 'Research activity', path: '/recent', columns: [
          { label: 'Peer', path: '/peer' }, { label: 'Activity', path: '/operation' }, { label: 'Candidate', path: '/candidate' }, { label: 'Detail', path: '/detail' },
        ] }],
      },
    }),
  });
  return { service, state, event,
    addPeer: (id: string, label: string) => { peers.set(id, label); event('peer.ready', { agentId: id, label }); },
    close: () => { closed = true; },
    stopReason: () => stopReason,
    drained: async () => { await storing; await queue; },
    best: () => best,
    peerLabel: (agentId: string) => peers.get(agentId),
    selection: () => best,
    patch: (candidate: Candidate) => Buffer.from(patches.get(candidate.id)!),
    candidates: () => [...candidates.values()],
  };
}

export async function withDeadline<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let rejectAborted: () => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAborted = () => reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
    signal.addEventListener('abort', rejectAborted, { once: true });
  });
  try { return await Promise.race([aborted, work()]); }
  finally { signal.removeEventListener('abort', rejectAborted!); }
}

export function appendResearchEvent(runtime: Runtime, output: string, entry: ResearchEvent) {
  appendFileSync(join(output, runtime.id, 'research-events.jsonl'), JSON.stringify({ ...entry, runtimeId: runtime.id }) + '\n', { mode: 0o600 });
}
