import type { Json } from "../../contracts/sdk.js";
export const protocol = 1;
export const actions = [
  "start",
  "create",
  "list",
  "inspect",
  "spawn",
  "send",
  "interrupt",
  "stop",
  "close",
] as const;
export type Action = (typeof actions)[number];
export interface Command {
  action: Action;
  requestId?: string;
  run?: string;
  member?: string;
  goal?: string;
  message?: string;
  count?: number;
  maxAgents?: number;
  maxConcurrent?: number;
  timeMs?: number;
  turnMs?: number;
  maxActivations?: number;
  maxQueue?: number;
  expectedRevision?: number;
  expectedTurnId?: string;
  redirect?: boolean;
  continue?: boolean;
  workspace?: "borrowed" | "managed";
  backend?: "codex" | "script";
  model?: string;
  provider?: string;
  authMode?: "chatgpt" | "gateway";
  responsesUrl?: string;
  effort?: string;
  permission?: "read-only" | "workspace-write";
  /** Trusted deployment fixture, never supplied by a model tool. */
  deployment?: string;
  codexBinary?: string;
  accountDirectory?: string;
  cursor?: number;
  client?: string;
}
export type Project = {
  directory: string;
  identity: string;
  launchDirectory: string;
};
export type Receipt = {
  launch: string;
  run?: string;
  requestId: string;
  state: string;
  deadline: number;
  created: boolean;
};
export interface MemberState {
  id: string;
  name: string;
  status:
    | "starting"
    | "queued"
    | "busy"
    | "idle"
    | "stopping"
    | "stopped"
    | "failed"
    | "unknown";
  revision: number;
  confirmedRevision?: number;
  activation?: string;
  session?: string;
  nativeTurn?: string;
  diagnostic?: { phase: string; code: string };
  outcome?: string;
  output?: string;
}
export interface View {
  protocol: 1;
  launch: string;
  run?: string;
  projectMode: "borrowed" | "managed";
  projectId?: string;
  status: "starting" | "open" | "closing" | "closed" | "unreachable";
  reason?: string;
  createdAt: number;
  deadline: number;
  revision: number;
  goal: string;
  members: MemberState[];
  maxAgents: number;
  maxConcurrent: number;
  counts: {
    starting: number;
    active: number;
    waiting: number;
    blocked: number;
    stopped: number;
  };
  remainingMs: number;
  sequence: number;
  changes: { sequence: number; kind: string; member?: string; at: number }[];
  tree?: {
    baseline: import("./evidence.js").TreeEvidence;
    current: import("./evidence.js").TreeEvidence;
    attribution: "observed-only";
  };
  verification?: Omit<import("./verification.js").Review, "tasks">;
  handoff?: Omit<import("./verification.js").Review, "tasks">;
  runtime?: { cursor: string; coverage: "structural" };
  report?: Json;
  cwd?: string;
  resultDirectory?: string;
  usage: { inputTokens: null; outputTokens: null; cost: null };
  progress: "starting" | "working" | "waiting" | "blocked" | "closed";
  evidence?: { path: string; sha256: string; changed: boolean }[];
}
export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export function requireValue(value: unknown, code = "INVALID"): asserts value {
  if (!value) fail(code);
}
