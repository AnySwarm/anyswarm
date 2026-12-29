import type { Agent, AgentPort, Activation, Cause, Medium, Json, Request, Requirement, Status, Cursor } from './sdk.js';

// Trusted adapter development only. The adapter is never given an Environment.
export interface Action {
  readonly activation?: Activation;
  medium: Medium;
  subject: string;
  generation: number;
  grantVersion: number;
  operationId: string;
  attemptId: string;
  op: string;
  input: Json;
  signal: AbortSignal;
}
export type ChangeRef = { topic: string; cursor: Cursor; changeId: string };
export type Effect = { value: Json; effect: 'none' | 'committed' | 'unverified'; version?: string };
export interface ManagedWrite {
  checkAuthorityAtCommit(): void;
  get(key: string): Json | undefined;
  put(key: string, value: Json): void;
  append(topic: string, value: Json): ChangeRef;
}
export interface ManagedDefinition {
  manifest: Readonly<Record<string, { effect: 'read' | 'write'; topic: string }>>;
  // M1 synchronous, local transaction. No remote I/O or arbitrary callbacks.
  run(tx: ManagedWrite, command: Action): Json;
}
export interface AttachedMedium {
  manifest: Readonly<Record<string, { effect: 'read' | 'write'; topic: string }>>;
  capabilities: readonly Requirement[];
  /** Optional synchronous, side-effect-free validation before a pending receipt is written. */
  validate?(c: Action): undefined;
  invoke(c: Action): Promise<Effect>;
  /** Keep successful unverified replies pending for an explicit status check. */
  readonly queryAfterReply?: boolean;
  resolve?(operationId: string, signal?: AbortSignal): Promise<Status>;
  disconnect(): Promise<void>;
}
export type Lease = { provider: string; deployment: string; resourceKey: string; generation: number };
export interface Provider {
  readonly deployment?: string;
  /** A process-local provider owns no resource that survives the process. */
  readonly processLocal?: true;
  /** A durable provider must prove no writer of this exact lease remains. */
  stopWriters?(agent: Agent, lease: Lease): Promise<'stopped' | 'unknown'>;
  capabilities: readonly Requirement[];
  allocate(a: Agent, req: Request, signal: AbortSignal): Promise<Lease>;
  allocateInWorkspace?(a: Agent, req: Request, signal: AbortSignal, project: import('../environments/workspace.js').Workspace): Promise<Lease>;
  find(a: Agent, req: Request): Promise<readonly Lease[] | 'unknown'>;
  release(l: Lease, req: Request): Promise<'released' | 'unknown'>;
}
export interface Executor {
  /** Strongest independent input boundary this executor can attest. */
  readonly inputReceipt?: 'session' | 'client';
  /** Optional deployment preflight. Authorization is rechecked on actual calls. */
  validateTools?(tools: readonly import('../sessions/tools.js').SessionTool[]): void;
  /** This adapter has side effects that cannot be fenced across a process exit. */
  readonly nonRecoverable?: true;
  /** Only for trusted in-process work without surviving writers. */
  readonly processLocal?: true;
  open(a: Agent, l: Lease): Promise<{ instance: string; capabilities: readonly Requirement[] }>;
  dispatch(
    x: Activation,
    a: Agent,
    cause: Cause,
    port: AgentPort,
    signal: AbortSignal,
    onSettled?: (status: 'settled' | 'failed') => void,
    onReceived?: (turn: Activation) => void,
  ): Promise<'accepted' | 'rejected' | 'unknown'>;
  status(x: Activation): Promise<'busy' | 'settled' | 'failed' | 'unknown'>;
  interrupt(x: Activation, req: Request): Promise<'stopped' | 'unknown' | 'unsupported'>;
  stop(a: Agent, req: Request): Promise<'stopped' | 'unknown'>;
}
// Optional host-owned artifact sink. freeze must cover all writers of this asset.
export interface ArtifactSink {
  freeze(lease: Lease, req: Request): Promise<{ snapshotId: string } | 'unknown'>;
  publish(snapshotId: string, req: Request): Promise<{ ref: string; digest: string } | 'unknown'>;
}
