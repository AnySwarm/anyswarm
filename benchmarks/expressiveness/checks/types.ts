import type { Fact, Json, Report } from '@anyswarm/core/build';
import type { SessionEvent } from '@anyswarm/core/sessions';

export type Event = SessionEvent & { seq: number; at: number; role: string };

export interface Call {
  agent: string;
  activation: string;
  role: string;
  name: string;
  input: Json;
  result: Json;
  code?: string;
  operationId?: string;
  effect?: string;
  seq: number;
  replySeq: number;
}

export interface Evidence {
  events: readonly Event[];
  /** Derived from matched request and reply events. A rejection has a code and a null result. */
  calls: readonly Call[];
  facts: readonly Fact[];
  files: readonly { agent: string; path: string; content: string }[];
  report: Report;
}

export function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
