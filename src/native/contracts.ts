export type Backend = 'codex' | 'pi' | 'orca' | 'sandbox';
export type Workspace = 'shared' | 'worktree';
export type Action = 'start' | 'create' | 'spawn' | 'list' | 'inspect' | 'send' | 'interrupt' | 'stop' | 'close';
export interface Request {
  action: Action;
  run?: string;
  member?: string;
  goal?: string;
  message?: string;
  count?: number;
  maxAgents?: number;
  timeMs?: number;
  maxTokens?: number;
  backend?: Backend;
  model?: string;
  workspace?: Workspace;
  requestId?: string;
}
export interface SessionOptions {
  cwd: string;
  shared: string;
  run: string;
  member: string;
  model?: string;
  signal?: AbortSignal;
  retainCleanup?(stop: () => Promise<void>): void;
  event(event: SessionEvent): void;
}
export type SessionEvent =
  | { type: 'started'; session: string }
  | { type: 'output'; text: string }
  | { type: 'usage'; tokens: number }
  | { type: 'idle'; interrupted?: boolean }
  | { type: 'failed'; error: string };
export interface NativeSession {
  send(message: string): Promise<void | { delivery: 'started_fresh'; previousSession: string; session: string }>;
  interrupt(): Promise<void>;
  stop(): Promise<void>;
}
