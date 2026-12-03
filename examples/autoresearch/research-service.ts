import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inProcessService, type JsonValue, type Runtime, type ServiceInterface } from '@anyswarm/core';

export const candidatePath = '.anyswarm-candidate.patch';
const maxPatch = 1024 * 1024 - 1536;
const patchChunk = 24 * 1024;
const maxNotes = 512;

export interface Evaluation {
  valid: boolean;
  score: number | null;
  feedback: JsonValue;
}

export interface Evaluator {
  start?(directory: string, signal: AbortSignal): Promise<void>;
  close?(): Promise<'complete' | 'pending'>;
  evidence?(): JsonValue;
  train(candidate: Buffer, signal: AbortSignal, admitted: (reference: string | number) => void): Promise<Evaluation>;
  final(candidate: Buffer, signal: AbortSignal): Promise<JsonValue>;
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
  targetScore?: number;
  deadlineAt: number;
  evaluationTimeoutMs: number;
  signal: AbortSignal;
  trainSignal?: AbortSignal;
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
  let closed = false;
  let stopReason: string | undefined;
  let queue = Promise.resolve();
  const project = (record: unknown) => record as JsonValue;
  const reached = (score: number, target: number) => options.direction === 'max' ? score >= target : score <= target;
  function event(operation: string, data: Omit<ResearchEvent, 'operation' | 'seq' | 'at' | 'type'> = {}) {
    const entry = { ...data, seq: events.length + 1, at: new Date().toISOString(), type: 'research' as const, operation };
    events.push(entry);
    options.traceEvent(entry);
    options.statusChanged();
  }
  function admit() {
    if (closed || stopReason || options.signal.aborted || events.length >= maxNotes) throw new Error('Research admissions are closed');
  }
  function state() {
    return {
      peers: [...peers].map(([agentId, label]) => ({ agentId, label })),
      best: best ? { id: best.id, score: best.evaluation?.score, author: peers.get(best.agentId) } : null,
      budget: { evaluations: reserved, maxEvaluations: options.maxEvaluations, deadlineAt: options.deadlineAt },
      recent: events.slice(-12).map(entry => ({ ...entry, peer: entry.agentId ? peers.get(entry.agentId) : 'host' })),
    };
  }
  function readEntirePatch(agentId: string, id: string) {
    const bytes = patches.get(id);
    return bytes !== undefined && reads.get(agentId)?.get(id) === bytes.length;
  }
  async function evaluate(candidate: Candidate, bytes: Buffer) {
    if (closed || stopReason || options.signal.aborted || Date.now() >= options.deadlineAt) {
      candidate.state = 'cancelled';
      event('candidate.cancelled', { agentId: candidate.agentId, candidate: candidate.id });
      return;
    }
    candidate.state = 'evaluating';
    event('train.started', { agentId: candidate.agentId, candidate: candidate.id });
    try {
      const signal = AbortSignal.any([options.trainSignal ?? options.signal, AbortSignal.timeout(options.evaluationTimeoutMs)]);
      const evaluation = await withDeadline(signal, () => options.evaluator.train(Buffer.from(bytes), signal, reference => {
        if (signal.aborted || candidate.state !== 'evaluating') return;
        candidate.officialJob = reference;
        event('train.admitted', { agentId: candidate.agentId, candidate: candidate.id, officialJob: reference });
      }));
      candidate.evaluation = evaluation;
      candidate.state = validScore(evaluation) ? 'scored' : 'invalid';
      event('train.returned', { agentId: candidate.agentId, candidate: candidate.id, score: evaluation.score });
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
    claim: (input, { caller, assertAuthorized }) => {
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
    },
    publish: (input, { caller, assertAuthorized }) => {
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
    },
    message: (input, { caller, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { peer, summary } = input as { peer: string; summary: string };
      if (peer === caller.agentId || !peers.has(peer)) throw new Error('Peer does not belong to this Run');
      event('peer.message', { agentId: caller.agentId, to: peer, detail: summary });
      return { sent: true };
    },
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
    submit: async (input, { caller, envelope, assertAuthorized }) => {
      assertAuthorized();
      admit();
      const { summary, basedOn } = input as { summary: string; basedOn?: string };
      if (basedOn && !readEntirePatch(caller.agentId, basedOn)) throw new Error('Read the referenced candidate before building on it');
      const bytes = await options.readPatch(caller.agentId, envelope.operation_id);
      assertAuthorized();
      admit();
      if (!bytes.length || bytes.length > maxPatch) throw new Error('Candidate patch is empty or exceeds the size limit');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const previous = known.get(sha256);
      if (previous) return { candidate: previous.id, status: previous.state, duplicate: true, sha256 };
      if (reserved >= options.maxEvaluations) throw new Error('Shared evaluation budget is exhausted');
      reserved++;
      const id = `candidate-${reserved}`;
      const path = join(options.outputDir, 'candidates', `${id}.patch`);
      const candidate: Candidate = { id, agentId: caller.agentId, summary, basedOn: basedOn ?? null, path,
        sha256, bytes: bytes.length, state: 'queued' };
      known.set(sha256, candidate);
      try {
        await mkdir(join(options.outputDir, 'candidates'), { recursive: true, mode: 0o700 });
        await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
        assertAuthorized();
        admit();
      } catch (error) {
        candidate.state = 'cancelled';
        candidates.set(id, candidate);
        throw error;
      }
      patches.set(id, bytes);
      candidates.set(id, candidate);
      event(basedOn ? 'candidate.built-on' : 'candidate.queued', { agentId: caller.agentId, candidate: id, sha256, detail: summary,
        ...(basedOn ? { basedOn, basedOnSha256: candidates.get(basedOn)!.sha256 } : {}) });
      queue = queue.then(() => evaluate(candidate, bytes));
      return { candidate: id, status: candidate.state, duplicate: false, sha256 };
    },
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
    drained: () => queue,
    best: () => best,
    peerLabel: (agentId: string) => peers.get(agentId),
    selection: () => best ?? [...candidates.values()].find(candidate => candidate.state === 'invalid'),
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
