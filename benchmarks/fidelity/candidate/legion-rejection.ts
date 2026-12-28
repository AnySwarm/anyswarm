import { setImmediate as drain } from 'node:timers/promises';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import type { AgentPort, Json } from '@anyswarm/core/build';
import { object, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { Team } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import { names } from './legion-seats.js';
import type { Packet } from '../model.js';

/** Actual executor admissions. Rejections never enter the worker callback. */
export async function rejectedDispatch(packet: Packet) {
  let now = 0;
  const rejected = new Set<string>(),
    received: Array<{ actor: string; input: Record<string, Json>; at: number }> = [];
  const active = new Map<string, () => void>(),
    attempts: Array<{ actor: string; phase: Json; reason: Json; accepted: boolean; at: number }> = [];
  const team = new Team({ names, now: () => now });
  const executor = scriptExecutor(async (port: AgentPort, signal) => {
    if (port.cause.kind === 'change') throw Error('Unexpected subscription');
    const actor = team.name(port.self.id),
      input = object(port.cause.value);
    received.push({ actor, input, at: now });
    const gate = Promise.withResolvers<void>();
    active.set(actor, gate.resolve);
    signal.addEventListener('abort', () => gate.resolve(), { once: true });
    await gate.promise;
    active.delete(actor);
  });
  const dispatch = executor.dispatch;
  executor.dispatch = async (...args) => {
    const input = object(args[2].kind === 'change' ? null : args[2].value),
      actor = team.name(args[1].id);
    const rejectKey =
      input.reason === 'start'
        ? actor + '/first'
        : actor === names[1] && (input.phase === 'final' || String(input.reason).startsWith('wake:'))
          ? actor + '/' + input.phase
          : undefined;
    const accepted = !rejectKey || rejected.has(rejectKey);
    if (rejectKey) rejected.add(rejectKey);
    attempts.push({ actor, phase: input.phase, reason: input.reason, accepted, at: now });
    return accepted ? dispatch(...args) : 'rejected';
  };
  const handle = await team.start({ provider: localProvider(), executor }, 60_000);
  const pump = async (at: number) => {
    now = at;
    for (let i = 0; i < 6; i++) {
      await drain();
      await team.advance(handle);
    }
  };
  const finish = async () => {
    for (const done of active.values()) done();
    for (let i = 0; i < 6; i++) await drain();
  };
  const observations: Array<unknown> = [];
  const observe = () => {
    const s = team.loop.status();
    observations.push({
      at: now,
      rounds: s.rounds_total,
      wakes: s.wakes_total,
      finalSent: s.final_sent,
      finalDone: s.final_done,
      state: s.state,
    });
  };
  try {
    for (let i = 0; i < 6; i++) await drain();
    await pump(600000);
    if (active.size !== 4) throw Error('Rejected initial admission prevented first real turns');
    observe();
    await finish();
    await pump(660000);
    team.loop.notice(names[1], { kind: 'mention', message: 1, thread: 1, from: names[0] }, 700000);
    await pump(702000);
    observe();
    await pump(703000);
    observe();
    team.loop.notice(names[1], { kind: 'mention', message: 2, thread: 1, from: names[0] }, 722000);
    await pump(724000);
    observe();
    await finish();
    await pump(725000);
    await pump(7799999);
    observe();
    // Complete any regular cadence prompt admitted before the work boundary.
    await finish();
    await pump(7799999);
    await pump(7800000);
    await pump(7800001);
    observe();
    await finish();
    await pump(7801000);
    observe();
    const report = await handle.result();
    return {
      events: [{ key: 'executorRejection', value: observations }],
      raw: { attempts, received, report },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } finally {
    await handle.stop(request('rejected-cleanup'));
  }
}
