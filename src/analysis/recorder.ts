import { commandCode, failure } from '../contracts/commands.js';
import type {
  Fact,
  Json,
  ObservationCursor,
  ReadSide,
  Report,
  RunRef,
  SafetyEnvelope,
  Snapshot,
  Target,
} from '../contracts/sdk.js';

/** @internal */
type Fields = Partial<Pick<Fact, 'subject' | 'actorId' | 'operationId' | 'attemptId' | 'causes' | 'data'>>;
/** @internal */
interface RecorderOptions {
  epoch?: number;
  window?: number;
  maxFacts?: number;
  programVersion?: string;
  blindSpots?: readonly string[];
  policy?: { cleanupMs: number; retention: number; reconcileMs: number; pageBytes: number; pageItems: number };
  /** Synchronous, public, authorized projection. Must not invoke a Medium. */
  state?: (target: Target) => Json;
}

function reference<T extends Target>(target: T) {
  return { kind: target.kind, run: target.run, id: target.id, generation: target.generation };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// Only structural metadata enters either live observations or the offline archive. Never
// spread an input, a tool response, a controller result, a transport error or a lease here.
const numbers = [
  'grantVersion',
  'version',
  'previousVersion',
  'count',
  'retries',
  'pendingHigh',
  'acked',
  'after',
  'through',
  'activations',
  'attempts',
  'inputTokens',
  'outputTokens',
  'cost',
  'tokens',
];
const strings = [
  'ownership',
  'mediumId',
  'activationId',
  'agentId',
  'subscriptionId',
  'changeId',
  'topic',
  'op',
  'trigger',
  'dispatch',
  'after',
  'through',
  'acked',
  'status',
  'version',
  'outcome',
  'effect',
  'digest',
  'phase',
  'state',
  'unit',
];
function metadata(value: unknown): Record<string, Json> {
  const data = object(value);
  const out: Record<string, Json> = {};
  for (const key of numbers) {
    const item = data[key];
    if (item === null || (typeof item === 'number' && Number.isFinite(item))) out[key] = item;
  }
  for (const key of strings) {
    const item = data[key];
    if (typeof item === 'string') out[key] = item;
  }
  if (data.code !== undefined) out.code = commandCode(data, 'INVALID');
  if (Array.isArray(data.capabilities))
    out.capabilities = data.capabilities.filter(
      c =>
        typeof c === 'string' &&
        [
          'orderedChanges',
          'conditionalWrite',
          'atomicReceipt',
          'commitFence',
          'boundedStop',
          'managedEgress',
          'isolatedWrites',
        ].includes(c),
    );
  if (Array.isArray(data.changeIds)) out.changeIds = data.changeIds.filter(x => typeof x === 'string');
  if (Array.isArray(data.grants))
    out.grants = data.grants.flatMap(entry => {
      const { topic, ops } = object(entry);
      return typeof topic === 'string' && Array.isArray(ops)
        ? [{ topic, ops: ops.filter(op => typeof op === 'string') }]
        : [];
    });
  return out;
}

/** Issue this capability to monitors after checking the run-level observation grant. */
export function readOnly(handle: ReadSide): ReadSide {
  return Object.freeze({ snapshot: handle.snapshot.bind(handle), watch: handle.watch.bind(handle) });
}

/** @internal Private host-side source. Only expose the ReadSide projection to observers. */
export class Recorder implements ReadSide {
  readonly #run: RunRef;
  readonly #limits: SafetyEnvelope;
  readonly #options: RecorderOptions;
  readonly #window: number;
  readonly #maxFacts: number;
  readonly #facts = new Map<number, Fact>();
  readonly #listeners = new Set<() => void>();
  readonly #targets = new Map<string, Target>();
  readonly #activeTurn = new Map<string, string>();
  readonly #links = new Map<string, string>();
  #seq = 0;
  #closed = false;
  #partial = false;
  #failed = 0;

  constructor(run: RunRef, limits: SafetyEnvelope, options: RecorderOptions = {}) {
    this.#run = reference(run) as RunRef;
    const {
      maxMembers,
      maxActivations,
      maxConcurrent,
      maxQueue,
      maxSubscriptions,
      maxRedeliveries,
      deadlineMs,
      turnMs,
    } = limits;
    this.#limits = {
      maxMembers,
      maxActivations,
      maxConcurrent,
      maxQueue,
      maxSubscriptions,
      maxRedeliveries,
      deadlineMs,
      turnMs,
    };
    this.#options = options;
    this.#window = options.window ?? 1024;
    this.#maxFacts = options.maxFacts ?? 65_536;
    for (const n of [this.#window, this.#maxFacts]) {
      if (!Number.isSafeInteger(n) || n <= 0) throw new RangeError('Observation capacity must be a positive integer');
    }
  }

  get blindSpots() {
    return this.#options.blindSpots ?? [];
  }

  get partial() {
    return this.#partial;
  }

  #cursor(seq: number) {
    return `observation:${this.#run.id}:${this.#options.epoch ?? this.#run.generation}:${seq}` as ObservationCursor;
  }

  // Join by explicit identities. Event time never establishes a cross-actor dependency.
  #causes(kind: string, fields: Fields, data: Record<string, Json>, id: string) {
    const linked = new Set(fields.causes);
    const depend = (key: string) => {
      const parent = this.#links.get(key);
      if (parent) linked.add(parent);
    };
    const { subject, actorId } = fields;
    const mediumId = subject?.kind === 'medium' ? subject.id : data.mediumId;
    const subscriptionId = subject?.kind === 'subscription' ? subject.id : data.subscriptionId;
    const source = JSON.stringify([mediumId, data.topic]);
    if (subscriptionId) depend('subscription:' + subscriptionId);
    if (mediumId && actorId) depend('binding:' + JSON.stringify([actorId, mediumId]));
    if (subject?.kind === 'activation') depend('activation:' + subject.id);
    if (kind === 'wake.eligible' || (kind === 'activation.dispatched' && data.trigger === 'change')) {
      depend('source:' + source);
    }
    if (kind === 'medium.read' && Array.isArray(data.changeIds)) {
      for (const key of data.changeIds) depend('change:' + key);
    }
    if (kind === 'run.closing' && data.changeId) depend('change:' + data.changeId);
    if (kind === 'run.closed') depend('closing');
    if (actorId && (kind === 'medium.read' || kind === 'medium.committed')) {
      depend('active:' + actorId);
      if (kind === 'medium.committed') depend('read:' + actorId);
    }
    if (subscriptionId && (kind.startsWith('subscription.') || kind === 'wake.eligible')) {
      this.#links.set('subscription:' + subscriptionId, id);
    }
    if (kind === 'binding.changed') this.#links.set('binding:' + JSON.stringify([subject?.id, mediumId]), id);
    if (kind === 'medium.committed') {
      this.#links.set('source:' + source, id);
      if (data.changeId) this.#links.set('change:' + data.changeId, id);
    }
    if (kind === 'run.closing') this.#links.set('closing', id);
    if (subject?.kind === 'activation') this.#links.set('activation:' + subject.id, id);
    if (actorId && subject && kind === 'activation.dispatched') {
      this.#activeTurn.set(actorId, subject.id);
      this.#links.set('active:' + actorId, id);
    }
    if (actorId && kind === 'medium.read') this.#links.set('read:' + actorId, id);
    if (
      actorId &&
      this.#activeTurn.get(actorId) === subject?.id &&
      ['activation.cancelled', 'activation.failed', 'activation.settled'].includes(kind)
    ) {
      this.#activeTurn.delete(actorId);
      this.#links.delete('active:' + actorId);
      this.#links.delete('read:' + actorId);
    }
    return [...linked];
  }

  emit(kind: string, fields: Fields = {}): Fact {
    const seq = ++this.#seq;
    const id = 'core:' + (this.#options.epoch ?? this.#run.generation) + ':' + seq;
    const data = metadata(fields.data);
    if (Array.isArray(data.changeIds)) {
      // A custom adapter may call an arbitrary value an ID. Never export its raw payload.
      data.changeIds = data.changeIds.filter(key => this.#links.has('change:' + key));
    }
    const fact: Fact = {
      id,
      kind,
      seq,
      runId: this.#run.id,
      epoch: this.#options.epoch ?? this.#run.generation,
      source: 'core',
      at: new Date().toISOString(),
      cursor: this.#cursor(seq),
      subject: reference(fields.subject ?? this.#run) as Target,
      actorId: fields.actorId,
      operationId: fields.operationId,
      attemptId: fields.attemptId,
      causes: this.#causes(kind, fields, data, id),
      data,
    };
    if (fact.subject) this.#targets.set(fact.subject.id, fact.subject);
    if (kind === 'activation.failed') this.#failed++;
    if (kind === 'evidence.gap') this.#partial = true;
    this.#facts.set(seq, fact);
    if (seq > this.#maxFacts) {
      this.#facts.delete(seq - this.#maxFacts);
      this.#partial = true;
      if (this.#links.size > 3 * this.#maxFacts) this.#links.clear();
    }
    for (const release of this.#listeners) release();
    return structuredClone(fact);
  }

  #check(target: Target) {
    const known = target.kind === 'run' ? this.#run : this.#targets.get(target.id);
    if (
      !known ||
      target.run !== this.#run.run ||
      target.kind !== known.kind ||
      target.id !== known.id ||
      target.generation !== known.generation
    )
      throw failure('DENIED');
  }

  async snapshot(target: Target = this.#run): Promise<Snapshot> {
    this.#check(target);
    const state = this.#options.state?.(target) ?? { failedActivations: this.#failed };
    return {
      target: reference(target) as Target,
      state: structuredClone(state),
      cursor: this.#cursor(this.#seq),
      coverage: this.#partial ? 'partial' : 'complete',
    };
  }

  async *watch(target: Target, opts: { after: ObservationCursor; signal?: AbortSignal }): AsyncIterable<Fact> {
    this.#check(target);
    target = reference(target) as Target;
    if (typeof opts.after !== 'string') throw failure('GAP');
    let seq = Number(opts.after.split(':').at(-1));
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > this.#seq || opts.after !== this.#cursor(seq))
      throw failure('GAP');
    const { signal } = opts;
    while (!signal?.aborted) {
      if (seq < this.#seq) {
        if (seq < this.#seq - this.#window) throw failure('GAP');
        const fact = this.#facts.get(++seq);
        if (!fact) throw failure('GAP');
        if (
          target.kind === 'run' ||
          (fact.subject?.kind === target.kind &&
            fact.subject.id === target.id &&
            fact.subject.generation === target.generation) ||
          (target.kind === 'agent' && target.id === fact.actorId)
        ) {
          yield structuredClone(fact);
        }
      } else if (this.#closed) return;
      else
        await new Promise<void>(resolve => {
          const release = () => {
            this.#listeners.delete(release);
            signal?.removeEventListener('abort', release);
            resolve();
          };
          this.#listeners.add(release);
          signal?.addEventListener('abort', release, { once: true });
        });
    }
  }

  /** Close long-lived watches. Reconciliation may still add evidence to future exports. */
  close() {
    this.#closed = true;
    for (const release of this.#listeners) release();
  }

  exportRecord(report: Report): Uint8Array {
    const { outcome, execution, resources, artifacts, evidence } = report;
    const { changeId } = object(report.result);
    const result = typeof changeId === 'string' && this.#links.has('change:' + changeId) ? { changeId } : null;
    const usage = Object.fromEntries(
      Object.entries(metadata(report.usage)).filter(([, v]) => typeof v === 'number' || v === null),
    );
    const facts = [...this.#facts.values()];
    const unknown = new Set<string>();
    const capabilities = new Set<string>();
    for (const fact of facts) {
      if (fact.kind === 'effect.unknown' && fact.operationId) unknown.add(fact.operationId);
      const verified = object(fact.data).capabilities;
      if (Array.isArray(verified)) for (const capability of verified) capabilities.add(capability);
    }
    const summary: Report = {
      runId: this.#run.id,
      outcome,
      execution,
      resources,
      artifacts,
      result,
      usage,
      evidence: this.#partial ? 'partial' : evidence,
      ...(report.pendingDeliveries?.length && {
        pendingDeliveries: report.pendingDeliveries.map(id => (this.#targets.has(id) ? id : 'pending')),
      }),
      ...(report.inventory?.projects && { inventory: report.inventory }),
      unresolved: report.unresolved.map(id => (this.#targets.has(id) || report.inventory?.projects?.some(p => p.id === id) || unknown.has(id) ? id : 'pending')),
    };
    return new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: 1,
        runId: this.#run.id,
        programVersion: this.#options.programVersion ?? 'unversioned',
        limits: { ...this.#limits, ...this.#options.policy },
        blindSpots: this.blindSpots,
        capabilities: [...capabilities],
        source: {
          name: 'core',
          epoch: this.#options.epoch ?? this.#run.generation,
          first: 1,
          last: this.#seq,
          omitted: this.#seq - this.#facts.size,
        },
        edges: facts.reduce((n, f) => n + f.causes.length, 0),
        facts,
        report: summary,
      }),
    );
  }
}
