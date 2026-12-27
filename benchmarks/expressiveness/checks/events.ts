import type { Call, Event } from './types.js';
import { expect } from './types.js';

type Request = Extract<Event, { type: 'call' }>;

/** Build a new projection every time. No saved "adopted" or "pass" flag participates. */
export function collectCalls(events: readonly Event[]): Call[] {
  const calls: Call[] = [];
  const pending = new Map<string, Request>();
  let last = -1;
  for (const e of events) {
    expect(Number.isSafeInteger(e.seq) && e.seq > last, 'Invalid session event order');
    last = e.seq;
    if (e.type !== 'result' && e.type !== 'call') continue;
    const key = JSON.stringify([e.agent.run, e.agent.id, e.agent.generation, e.activation.id, e.id]);
    if (e.type === 'call') {
      expect(!pending.has(key), 'Unresolved call ID reused');
      pending.set(key, e);
    } else {
      const request = pending.get(key);
      expect(request && request.role === e.role, 'Tool reply does not belong to this member and activation');
      pending.delete(key);
      calls.push({ agent: e.agent.id, activation: e.activation.id, role: e.role, name: request.name,
        input: request.arguments, result: e.ok ? e.value : null, operationId: e.operationId, effect: e.effect,
        ...(e.ok ? {} : { code: e.code }), seq: request.seq, replySeq: e.seq });
    }
  }
  expect(!pending.size, 'Missing tool reply');
  return calls;
}
