import { setImmediate as drain } from 'node:timers/promises';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import type { AgentPort } from '@anyswarm/core/build';
import { longTrial } from '../../../examples/swarm-program/expressiveness/live/continuous.js';
import { bound, object, request } from '../../../examples/swarm-program/expressiveness/common.js';

export type ClockAction = { at: number; kind: string; actor?: string; text?: string };
export type ClockInput = { members: number; events: ClockAction[] };
export type Sent = { agent: string; at: number; round: number; kind: string; why: string };
export const seat = (index: number) => 'agent-' + String(index + 1).padStart(3, '0');

/** Exercise the previous longTrial itself. Hold the controlled workers,
 * never decide when the old Controller sends its next activation. */
export async function legacyLoop(input: ClockInput) {
  let now = 0,
    closing = false;
  const trial = longTrial('legion', () => (closing ? 0 : 3_600_000 - now));
  const names = new Map<string, string>();
  const active = new Map<string, { port: AgentPort; done: () => void }>();
  const prompts: Sent[] = [];
  const dispatches: unknown[] = [];
  const executor = scriptExecutor(async (port, signal) => {
    if (port.cause.kind === 'change') throw Error('Unexpected change in old L2');
    const name = names.get(port.self.id) ?? seat(names.size);
    names.set(port.self.id, name);
    const start = object(port.cause.value);
    dispatches.push({ name, at: now, activation: port.activation, command: start });
    if (start.phase === 'final') return;
    prompts.push({ at: now, agent: name, round: Number(start.round), kind: 'loop', why: 'turn_end' });
    await new Promise<void>((done) => {
      active.set(name, { port, done });
      signal.addEventListener('abort', () => done(), { once: true });
    });
  });
  const host = createHost({ managed: trial.managed, profiles: { peer: { provider: localProvider(), executor } } });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 10_000, deadlineMs: 15_000 },
    request('old-loop'),
  );
  const observations = [];
  try {
    await drain();
    if (active.size !== input.members) throw Error('L2 did not open the four workers');
    for (const entry of input.events) {
      now = entry.at;
      const actor = entry.actor ?? '';
      if (entry.kind === 'worker_complete') {
        const turn = active.get(actor);
        if (!turn) throw Error('Completion did not reach an active worker');
        active.delete(actor);
        turn.done();
      } else if (entry.kind === 'top_level_post') {
        const member = active.get(actor);
        if (!member || !entry.text) throw Error('Missing active posting member');
        await member.port.invoke(
          await bound(member.port, 'board'),
          'write',
          { text: entry.text, argv: [] },
          request('post-' + now),
        );
      }
      await drain();
      if (entry.kind === 'tick')
        observations.push({
          at: now,
          prompts: prompts.filter((p) => p.agent === seat(1) && p.round > 1),
        });
    }
  } finally {
    closing = true;
    for (const { done } of active.values()) done();
  }
  const report = await handle.result();
  return {
    events: [
      { key: 'promptsByTick', value: observations },
      { key: 'memberCount', value: names.size },
    ],
    raw: { dispatches, report },
    records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
  };
}
