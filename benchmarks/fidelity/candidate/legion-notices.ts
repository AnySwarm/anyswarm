import {
  TeamLoop,
  type Command,
} from '../../../examples/swarm-program/expressiveness/reference/legion/loop.js';
import type { Packet } from '../model.js';
const names = ['agent-001', 'agent-002', 'agent-003', 'agent-004'];
const target = names[1];
export function noticeLifecycle(packet: Packet) {
  const loop = new TeamLoop(names),
    commands: Command[] = [];
  const tick = (at: number, send?: (c: Command) => boolean) => {
    const next = loop.tick(at, false, send);
    commands.push(...next);
    return next.filter((c) => c.agent === target);
  };
  for (const c of tick(0)) {
    loop.delivered(c, 0);
    loop.complete(c);
  }
  // All initial members need a real completion, independent of target projection.
  for (const c of commands)
    if (c.agent !== target) {
      loop.delivered(c, 0);
      loop.complete(c);
    }
  const mention = (id: number, at: number) =>
    loop.notice(target, { kind: 'mention', message: id, thread: id, from: names[0] }, at);
  const summary = (c: Command) => ({ at: c.at, round: c.round, reason: c.reason, messages: c.messages });
  const values: Record<string, unknown> = {};
  if (['ordinaryWake', 'ordinaryRefusal'].includes(packet.vector)) {
    mention(1, 1199000);
    tick(1199000);
    if (packet.input.refuse) tick(1200000, (c) => c.agent !== target);
    const [regular] = tick(packet.input.refuse ? 1200500 : 1200000);
    loop.delivered(regular, regular.at);
    loop.complete(regular);
    values.regular = summary(regular);
    values.next = tick(1205000).map(summary);
    values.wakes = loop.status().agents[target].wakes;
  } else if (['noticeWindow', 'wakeWindow'].includes(packet.vector)) {
    if (packet.input.wake) mention(1, 0);
    for (let i = 1; i <= 101; i++)
      loop.notice(
        target,
        { kind: 'channel', message: i + (packet.input.wake ? 1 : 0), thread: i, from: names[0] },
        i * 5000,
      );
    const [regular] = tick(1200000);
    values.prompt = summary(regular);
  } else if (packet.vector === 'retainedRefusal') {
    const [regular] = tick(1200000);
    loop.delivered(regular, regular.at);
    loop.complete(regular);
    mention(2, 1206000);
    tick(1207999);
    const [wake] = tick(1208000);
    loop.deferred(wake);
    values.afterRefusal = loop.status().agents[target];
    values.beforeNotice = tick(1209000).map(summary);
    mention(3, 1211000);
    const [retry] = tick(1213000);
    values.retry = summary(retry);
    loop.delivered(retry, retry.at);
    loop.complete(retry);
    values.wakes = loop.status().agents[target].wakes;
  } else throw Error('Unknown notice lifecycle vector');
  return {
    events: Object.entries(values).map(([key, value]) => ({ key, value })),
    raw: { commands, status: loop.status() },
  };
}
