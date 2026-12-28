import { setImmediate as drain } from 'node:timers/promises';
import type { AgentPort, Handle, Json } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { object, bound, request, requireThat } from '../../../examples/swarm-program/expressiveness/common.js';
import { Team, type TeamPrompts } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import type { SharedMain } from '../../../examples/swarm-program/expressiveness/reference/legion/repository.js';
import type { ClockInput } from './legacy.js';
import { seat } from './legacy.js';

export const names = Array.from({ length: 4 }, (_, i) => seat(i));

/** External actions only. Workers stay inside their SDK turns until explicit completion. */
export async function controlledSeats<T>(
  repo: SharedMain | undefined,
  exercise: (control: {
    team: Team;
    advance: (now: number) => Promise<void>;
    finish: (name?: string) => Promise<void>;
    invoke: (name: string, op: string, payload?: Json) => Promise<Record<string, Json>>;
    sent: Array<{ name: string; at: number; input: Record<string, Json> }>;
  }) => Promise<T>,
  prompts?: TeamPrompts,
) {
  let now = 0,
    requestNumber = 0;
  const calls: unknown[] = [],
    sent: Array<{ name: string; at: number; input: Record<string, Json> }> = [];
  const team = new Team({
    names,
    now: () => now,
    repository: repo,
    prompts,
    onCall: ({ subject, generation, operationId, op, input }, actor, value) =>
      calls.push({ actor, subject, generation, operationId, op, input, value }),
  });
  const active = new Map<string, { done: () => void; port: AgentPort }>();
  const executor = scriptExecutor(async (port, signal) => {
    requireThat(port.cause.kind !== 'change', 'Unexpected subscription');
    const name = team.name(port.self.id);
    const input = object(port.cause.value);
    requireThat(input.name === name, 'Misdirected prompt');
    sent.push({ name, at: now, input });
    const gate = Promise.withResolvers<void>();
    active.set(name, { done: gate.resolve, port });
    signal.addEventListener('abort', () => gate.resolve(), { once: true });
    await gate.promise;
    active.delete(name);
  });
  const handle: Handle = await team.start({ provider: localProvider(), executor }, 120_000);
  const advance = async (at: number) => {
    now = at;
    await team.advance(handle);
    await drain();
    await team.advance(handle);
  };
  const finish = async (name?: string) => {
    if (name) {
      const seat = active.get(name);
      requireThat(seat, 'No such active member');
      seat.done();
    } else for (const turn of active.values()) turn.done();
    await drain();
    await team.advance(handle);
    await drain();
  };
  const invoke = async (name: string, op: string, payload: Json = {}) => {
    const port = active.get(name)?.port;
    requireThat(port, 'Cannot dispatch outside a live turn');
    const medium = await bound(port, ['post', 'read', 'wait'].includes(op) ? 'message_board' : 'local_workspace');
    const { value } = await port.invoke(medium, op, payload, request('action-' + ++requestNumber));
    return object(value);
  };
  let result: T;
  try {
    await drain();
    await team.advance(handle);
    requireThat(active.size === 4, 'Worker barrier not reached');
    result = await exercise({ team, advance, finish, invoke, sent });
  } finally {
    if (team.loop.status().state !== 'done') {
      for (const turn of active.values()) turn.done();
      await drain();
      await handle.stop(request('controlled-stop'));
    }
  }
  const report = await handle.result();
  return {
    result,
    raw: { calls, sent, report },
    records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
  };
}

export async function idleProbe(input: ClockInput) {
  const { result, raw, records } = await controlledSeats(undefined, async ({ advance, finish, sent, invoke }) => {
    const history = [];
    for (const event of input.events) {
      await advance(event.at);
      if (event.kind === 'worker_complete') await finish(event.actor);
      else if (event.kind === 'top_level_post') await invoke(event.actor!, 'post', { text: event.text! });
      else if (event.kind === 'tick')
        history.push({
          at: event.at,
          prompts: sent
            .filter((m) => m.name === seat(1) && m.input.round !== 1)
            .map((m) => ({
              agent: m.name,
              at: m.at,
              kind: m.input.phase,
              round: m.input.round,
              why: m.input.reason,
            })),
        });
    }
    return { history, total: new Set(sent.map((m) => m.name)).size };
  });
  return {
    events: [
      { key: 'promptsByTick', value: result.history },
      { key: 'memberCount', value: result.total },
    ],
    raw,
    records,
  };
}
