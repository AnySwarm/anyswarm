export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type Ref<K extends string> = Readonly<{ kind: K; id: string; run: string; generation: number }>;
export type Agent = Ref<'agent'>;
export type Medium = Ref<'medium'>;
export type Activation = Ref<'activation'>;
export type Sub = Ref<'subscription'>;
export type RunRef = Ref<'run'>;
export type Target = Agent | Medium | Activation | Sub | RunRef;
export type Request = { requestId: string };
export type Cursor = string & { readonly _cursor: unique symbol };
export type ObservationCursor = string & { readonly _observation: unique symbol };
export type StartAt = 'beginning' | 'now' | Cursor;
export interface Topic {
  medium: Medium;
  topic: string;
}
export type Grant = { topic: string; ops: readonly string[] };
export type CommandFailure = {
  code:
    | 'DENIED'
    | 'CONFLICT'
    | 'FULL'
    | 'CLOSING'
    | 'UNSUPPORTED'
    | 'GAP'
    | 'UNKNOWN'
    | 'INVALID'
    | 'EXPIRED'
    | 'UNAVAILABLE';
  requestId?: string;
  operationId?: string;
  retryable: boolean;
};
export interface Status {
  operationId: string;
  state: 'pending' | 'confirmed' | 'rejected' | 'unknown';
  receiptRef?: string;
  target?: Target;
  effect?: 'committed' | 'not_committed' | 'unknown' | 'unverified';
  version?: string;
}
export type Lookup = { operationId: string } | { requestId: string };
export interface Change {
  id: string;
  data: Json;
  cursor: Cursor;
}
export interface Page {
  items: readonly Change[];
  through: Cursor;
  hasMore: boolean;
  proof: string;
}
export interface Wake {
  subscription: Sub;
  source: Topic;
  after: Cursor;
  through: Cursor;
}
export type Cause = { kind: 'start' | 'input'; value: Json } | { kind: 'change'; wake: Wake };
export type Snapshot = { target: Target; cursor: ObservationCursor; state: Json; coverage: 'complete' | 'partial' };
export type Fact = {
  id: string;
  cursor: ObservationCursor;
  runId: string;
  source: string;
  epoch: number;
  seq: number;
  kind: string;
  at: string;
  subject?: Target;
  actorId?: string;
  operationId?: string;
  attemptId?: string;
  causes: readonly string[];
  data: Json;
};
export interface ReadSide {
  snapshot(target?: Target): Promise<Snapshot>;
  watch(target: Target, opts: { after: ObservationCursor; signal?: AbortSignal }): AsyncIterable<Fact>;
}
export interface Work {
  // Typed helper over invoke("read") on an authorized ordered Medium. Does not acknowledge.
  readTopic(
    source: Topic,
    opts: { after: StartAt; limit: number },
    req: Request,
  ): Promise<Pick<Page, 'items' | 'through' | 'hasMore'>>;
  invoke(
    m: Medium,
    op: string,
    data: Json,
    req: Request,
  ): Promise<{
    value: Json;
    operationId: string;
    effect: 'committed' | 'unverified' | 'none';
    version?: string;
  }>;
  lookup(key: Lookup): Promise<Status>;
}
export interface SafetyEnvelope {
  maxMembers: number;
  maxActivations: number;
  maxConcurrent: number;
  maxQueue: number;
  maxSubscriptions: number;
  maxRedeliveries: number;
  deadlineMs: number;
  turnMs: number;
}
export type Requirement =
  | 'orderedChanges'
  | 'conditionalWrite'
  | 'atomicReceipt'
  | 'commitFence'
  | 'boundedStop'
  | 'managedEgress'
  | 'isolatedWrites';
export type MediumSpec = {
  adapter: string;
  ownership: 'owned' | 'attached';
  config: Json;
  requires?: readonly Requirement[];
};
export type SpawnSpec = {
  name: string;
  profile: string;
  workspace?: string;
  requires?: readonly Requirement[];
};
export type Subscription = { source: Topic; after: StartAt };
export type StopReceipt = {
  operationId: string;
  status: 'confirmed' | 'pending';
  execution: 'stopped' | 'unknown' | 'na';
  remaining: readonly string[];
};
export type Binding = { version: number; effective: readonly Grant[] };
export interface Delegation {
  name: string;
  issuer: Agent;
  profile: string;
  maxChildren: number;
  childGrants: readonly { name: string; medium: Medium; grants: readonly Grant[] }[];
  allowInitialStart: boolean;
}
export interface Controls extends ReadSide, Work {
  readonly run: RunRef;
  spawn(spec: SpawnSpec, req: Request): Promise<Agent>;
  bind(a: Agent, m: Medium, grants: readonly Grant[], req: Request & { ifVersion: number }): Promise<Binding>;
  activate(a: Agent, input: Json, req: Request): Promise<Activation>;
  wakeOn(a: Agent, spec: Subscription, req: Request): Promise<Sub>;
  stop(t: Exclude<Target, RunRef>, req: Request): Promise<StopReceipt>;
}
export interface Setup extends Controls {
  mount(name: string, spec: MediumSpec, req: Request): Promise<Medium>;
  delegate(rule: Delegation, req: Request): Promise<void>;
  finishOn(source: Topic, req: Request): Promise<void>;
}
export interface Controller extends Controls {
  readonly signal: AbortSignal;
  finish(result: Json, req: Request): Promise<void>;
}
export type Program<I extends Json> = {
  name: string;
  setup(env: Setup, input: I): Promise<void>;
  controller?(env: Controller, input: I): Promise<void>;
};

// Tool projection. Actual caller is injected by the trusted host.
export interface AgentPort extends Work {
  bindings(): Promise<readonly {
    name: string;
    medium: Medium;
    grants: readonly Grant[];
    /** Granted writes backed by local atomic receipts. Invocation still rechecks authority. */
    committedWrites: readonly Grant[];
  }[]>;
  readonly self: Agent;
  readonly cause: Cause;
  readonly activation: Activation;
  changes(w: Wake, opts: { limit: number }): Promise<Page>;
  ack(s: Sub, proof: string, req: Request): Promise<void>;
  wakeOnSelf(spec: Subscription, req: Request): Promise<Sub>;
  spawn(rule: string, req: Request): Promise<Agent>;
  bind(child: Agent, rule: string, preset: string, req: Request & { ifVersion: number }): Promise<Binding>;
  startChild(child: Agent, rule: string, req: Request): Promise<Activation>;
}

export interface Plan {
  ok: boolean;
  unsupported: readonly string[];
  effective: Json;
  blindSpots: readonly string[];
}
export interface Operation extends Status {
  attemptId: string;
  medium: string;
  op: string;
  subject: string;
  generation: number;
  turn?: string;
  boundary: 'transaction' | 'adapter';
}
export type Report = {
  operations?: readonly Operation[];
  operationCount?: number;
  /** Recipient Turns whose application prefix remains reserved. */
  pendingDeliveries?: readonly string[];
  runId: string;
  outcome: 'completed' | 'cancelled' | 'expired' | 'failed';
  result: Json;
  execution: 'stopped' | 'unknown';
  resources: 'released' | 'retained' | 'pending';
  artifacts: 'published' | 'incomplete' | 'na';
  evidence: 'complete' | 'partial';
  unresolved: readonly string[];
  usage: Json;
  /** Evidence for deployments that advertise a trusted input boundary. */
  receipts?: readonly { agent: Agent; turn: Activation; level: 'session' | 'client'; received: boolean }[];
  /** Sanitized context for an author command. No adapter messages or inputs. */
  problem?: {
    stage: 'spawn' | 'tools' | 'mount' | 'bind' | 'input' | 'stop' | 'control';
    code: CommandFailure['code'];
    member?: string;
    medium?: string;
    tool?: string;
    hint?: string;
    operationId?: string;
  };
  /** Allocation operation IDs correlate cleanup even when a lease never arrives. */
  inventory?: {
    projects?: readonly {
      id: string;
      kind: 'managed' | 'borrowed';
      state: 'pending' | 'preserved';
      users: readonly string[];
    }[];
    members: readonly {
      agent: Agent;
      operationId: string;
      allocated: boolean;
      stopped: boolean;
      released: boolean;
    }[];
    media: readonly { medium: Medium; ownership: 'owned' | 'attached'; disconnected: boolean }[];
  };
};
export interface Handle extends ReadSide {
  /** Wait for the setup barrier, independent of diagnostic retention. */
  ready(): Promise<void>;
  /** Request one serialized clock evaluation on a timed policy. */
  tick(): Promise<void>;
  readonly run: RunRef;
  input(target: Agent, value: Json, req: Request): Promise<Activation>;
  /** Interrupt only the observed turn. The member can still receive later work. */
  interrupt(agent: Agent, activation: Activation, req: Request): Promise<StopReceipt>;
  /** Retire an externally controllable member, including its queued work and owned resources. */
  stopAgent(agent: Agent, req: Request): Promise<StopReceipt>;
  stop(req: Request): Promise<StopReceipt>;
  result(): Promise<Report>;
  lookup(key: Lookup): Promise<Status>;
  reconcile(req: Request): Promise<Report>;
  exportRecord(): Promise<Uint8Array>;
}
export type Recovery = Pick<Handle, 'run' | 'lookup' | 'reconcile' | 'exportRecord'>;
export type RecoveryResult =
  | { kind: 'resumed'; handle: Handle; epoch: number }
  | { kind: 'terminal'; report: Report }
  | { kind: 'pending'; unresolved: readonly string[] };
export interface Host {
  /** Explicitly acquire an interrupted durable Run. Never calls setup again. */
  recover(run: RunRef, request: Request): Promise<RecoveryResult>;
  reopenForReview(run: RunRef): Promise<Recovery>;
  plan<I extends Json>(p: Program<I>, input: I, limits: SafetyEnvelope): Promise<Plan>;
  start<I extends Json>(p: Program<I>, input: I, limits: SafetyEnvelope, req: Request): Promise<Handle>;
}
export interface RecordReader {
  report(): Report;
  history(filter?: { kind?: string; actorId?: string; operationId?: string }): Iterable<Fact>;
  verify(): { verdict: 'consistent' | 'violated' | 'inconclusive'; gaps: readonly string[] };
}
