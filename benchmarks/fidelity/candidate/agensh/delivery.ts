import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  EventInbox,
  groupBatch,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import type { Packet, Sample } from '../../model.js';
export async function deliveryProbe(p: Packet): Promise<Sample> {
  if (p.id === 'A05') return (await import('./history-native.js')).nativeHistoryProbe(p);
  if (p.id === 'A02') {
    let now = 0;
    const inbox = new EventInbox(join(p.work, 'events.sqlite'), () => now),
      prompts: string[][] = [];
    const mode = String(p.input.mode);
    try {
      for (const [id, kind] of [
        ['group', 'post'],
        ['git', 'push'],
        ['system', 'notice'],
      ])
        inbox.push({ id, kind, text: id });
      if (mode !== 'absent') inbox.push({ id: 'kickoff', kind: 'dm', text: 'Begin work', kickoff: true });
      const receive = async (events: Parameters<Parameters<EventInbox['deliver']>[0]>[0]) => {
        prompts.push(events.map((e) => e.kind));
        if (mode === 'fail' || (mode === 'recovery' && prompts.length === 1))
          throw Error('Controlled receiver unavailable');
      };
      if (mode === 'absent') {
        now = (p.input.ticks as number[])[0];
        await inbox.deliver(receive);
        const before = prompts.slice();
        now = (p.input.ticks as number[])[1];
        await inbox.deliver(receive);
        return {
          events: [
            { key: 'first', value: prompts[0] },
            { key: 'waiting', value: { before, at: prompts[0] } },
            { key: 'states', value: inbox.states() },
          ],
          raw: { prompts, rows: inbox.states(), at: now, waitMs: inbox.kickoffWaitMs },
        };
      }
      await inbox.deliver(receive);
      if (mode === 'present') await inbox.deliver(receive);
      if (mode === 'recovery') {
        now = 999;
        await inbox.deliver(receive);
        const early = prompts.slice(1);
        now = 1000;
        await inbox.deliver(receive);
        const late = prompts.at(-1);
        await inbox.deliver(receive);
        return {
          events: [
            { key: 'first', value: prompts[0] },
            { key: 'early', value: early },
            { key: 'late', value: late },
            { key: 'later', value: prompts.slice(1) },
            { key: 'states', value: inbox.states() },
          ],
          raw: { prompts, rows: inbox.states() },
        };
      }
      return {
        events: [
          { key: 'first', value: prompts[0] },
          ...(mode === 'present' ? [{ key: 'later', value: prompts[1] }] : []),
          { key: 'states', value: inbox.states() },
        ],
        raw: { prompts, rows: inbox.states() },
      };
    } finally {
      inbox.close();
    }
  }
  const messages = Array.from({ length: Number(p.input.count) }, (_, i) => ({
    id: String(i + 1),
    kind: 'post',
    text: i === 0 ? 'hello @worker2' : 'message-' + (i + 1),
  }));
  const result = await groupBatch(messages, p.work, 'worker2'),
    history = result.path
      ? (await readFile(result.path, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { id: string })
      : [];
  return {
    events: [
      { key: 'inline', value: result.inline.map((e) => Number(e.id)) },
      { key: 'history', value: history.map((e) => Number(e.id)) },
      ...(result.path ? [{ key: 'mentions', value: result.mentions }] : []),
    ],
    raw: { messages, result, history },
  };
}
