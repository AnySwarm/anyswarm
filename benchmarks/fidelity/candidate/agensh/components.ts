import { join } from 'node:path';
import {
  ContextBoard,
  type Note,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/board.js';
import {
  RunClock,
  SkillPolicy,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import type { Packet, Sample } from '../../model.js';
const sample = (values: Record<string, unknown>, raw: Record<string, unknown>): Sample => ({
  events: Object.entries(values).map(([key, value]) => ({ key, value })),
  raw,
});
const simple = (n: Note) => ({ author: n.thread_id, type: n.type, content: n.content });
export async function componentProbe(p: Packet): Promise<Sample> {
  const input = p.input;
  if (p.id === 'A01') {
    const clock = new RunClock(0, Number(input.durationMs));
    return sample(
      {
        starts: clock.kickoffTimes(Number(input.workers)),
        skills: new SkillPolicy().installed(),
        sharedEnd: clock.end,
      },
      { configuration: { members: input.workers, durationMs: clock.duration } },
    );
  }
  if (p.id === 'A12') {
    const policy = new SkillPolicy();
    if (input.ticks) {
      const ticks = input.ticks as number[],
        nudges: number[] = [],
        recipients: string[] = [];
      for (const seconds of ticks) {
        const at = seconds * 1000;
        const targets = policy.idle(
          at,
          (input.workers as string[]).map((account) => ({
            account,
            inTurn: account === 'busy',
            pending: account === 'pending' ? 1 : 0,
            retired: account === 'retired',
            idleMs: at,
          })),
        );
        for (const account of targets) {
          nudges.push(at);
          recipients.push(account);
        }
      }
      return sample({ nudges, recipients }, { ticks, policy: 'idle-watchdog' });
    }
    const nudges: number[] = [],
      repeat: number[] = [];
    for (const wrote of input.notes as boolean[]) {
      const actor = 'worker' + nudges.length;
      policy.begin(actor, 0, 0);
      const first = Number(policy.ended(actor, wrote ? 1 : 0, 'end_turn', false, 0));
      nudges.push(first);
      const again = first ? Number(policy.ended(actor, wrote ? 1 : 0, 'end_turn', false, 0)) : 0;
      repeat.push(first + again);
    }
    return sample({ nudges, repeat }, { notes: input.notes, policy: 'publish-nudge' });
  }
  if (p.id === 'A14') {
    const start = Number(input.start) * 1000,
      clock = new RunClock(start, Number(input.duration) * 1000),
      ticks = input.ticks as number[];
    const refresh = ticks.map((at) => clock.canAdmit(start + at));
    const identity = clock.admit('worker1', 'request-before-cutoff', start + ticks[0]);
    return sample(
      { refresh, admitted: [...refresh, identity !== undefined && clock.mayConnect(identity, clock.end)] },
      { clock: { start, end: clock.end, cutoff: clock.refreshUntil }, identity },
    );
  }
  if (p.id === 'A15') {
    const clock = new RunClock(0, Number(input.duration) * 1000);
    return sample(
      { reminders: clock.reminders((input.ticks as number[]).map((t) => t * 1000)) },
      { clock: { end: clock.end, cutoff: clock.refreshUntil } },
    );
  }
  let now = 100_000_000;
  const board = new ContextBoard(join(p.work, 'board.sqlite'), () => now);
  try {
    if (p.id === 'A07') {
      board.publish('worker1', { type: 'CLAIM', content: 'normalize' });
      const visible = (input.ticks as number[]).map((t) =>
        board.read(100_000_000 + t * 1000).some((n) => n.type === 'CLAIM'),
      );
      return sample({ visible, history: board.history().map(simple) }, { persisted: board.history() });
    }
    if (p.id === 'A08') {
      if (input.short) {
        const lengths: unknown[] = [],
          statuses: string[] = [];
        for (const type of ['FACT', 'OBSERVED', 'FAIL', 'CLAIM', 'PATCH_SUMMARY', 'SUGGESTION'])
          for (const requested of input[
            type === 'PATCH_SUMMARY' || type === 'SUGGESTION' ? 'long' : 'short'
          ] as number[]) {
            const prefix =
              type === 'PATCH_SUMMARY'
                ? 'files=x | idea=y | evidence=passed '
                : type === 'SUGGESTION'
                  ? 'change=x | evidence=passed '
                  : '';
            const result = board.publish('worker1', {
              type,
              content: prefix + 'x'.repeat(requested - prefix.length),
            });
            statuses.push(result.status);
            lengths.push([type, requested, board.history().at(-1)!.content.length]);
          }
        return sample({ lengths, statuses, historyCount: board.count }, { persisted: board.history() });
      }
      const statuses: string[] = [];
      for (const type of ['PATCH_SUMMARY', 'SUGGESTION'])
        for (const value of input.values as string[]) {
          const prefix = type === 'PATCH_SUMMARY' ? 'files=x | idea=fix ' : 'change=fix ';
          const evidence =
            value === 'missing' ? '' : value === 'pending' ? ' | evidence=pending' : ' | evidence=probe passed';
          statuses.push(board.publish('worker1', { type, content: prefix + evidence }).status);
        }
      return sample({ statuses, history: board.history().map((n) => n.content) }, { persisted: board.history() });
    }
    if (p.id === 'A09') {
      if (input.count) {
        for (let i = 0; i < Number(input.count); i++)
          board.publish('worker1', { type: 'FACT', content: 'fact-' + i });
        const rows = board.retained();
        return sample(
          {
            window: { count: rows.length, first: rows[0].content, last: rows.at(-1)!.content },
            historyCount: board.count,
            oldestGrep: board.history('fact-0').map((n) => n.content),
          },
          { first: rows[0], last: rows.at(-1), persistedCount: board.count },
        );
      }
      const delegation = String(input.delegation);
      board.publish('worker1', {
        type: 'PATCH_SUMMARY',
        content: 'files=parse.py | idea=one | evidence=passed',
        delegation,
      });
      board.publish('worker1', {
        type: 'PATCH_SUMMARY',
        content: 'files=parse.py | idea=two | evidence=verified',
        delegation,
      });
      board.publish('worker2', {
        type: 'PATCH_SUMMARY',
        content: 'files=parse.py | idea=other | evidence=passed',
        delegation,
      });
      board.publish('worker1', { type: 'FAIL', content: 'test_two.py failed', delegation });
      const current = board
        .read()
        .map((n) => ({
          thread_id: n.thread_id,
          type: n.type,
          content: n.content,
          delegation_id: n.delegation_id,
          ...(n.invalidated ? { _invalidated_by_fail: n.invalidated } : {}),
          ...(n.verified ? { _verified_checkpoint: true } : {}),
        }))
        .sort((a, b) => a.type.localeCompare(b.type) || a.thread_id.localeCompare(b.thread_id));
      return sample(
        { current, history: board.history().map(simple) },
        { persisted: board.history(), recent: board.retained() },
      );
    }
    if (p.id === 'A10') {
      board.publish('worker1', { type: 'FACT', content: 'known fact' });
      board.publish('worker1', { type: 'FACT', content: 'known fact' });
      if (input.readers) {
        const [a, b] = input.readers as string[];
        const first = board.snapshot(a),
          second = board.snapshot(a),
          otherFirst = board.snapshot(b);
        board.publish('worker1', { type: 'FACT', content: 'known fact' });
        return sample(
          { first, second, otherFirst, lateDuplicate: board.snapshot(a) },
          { persisted: board.history() },
        );
      }
      board.publish('worker1', { type: 'CLAIM', content: 'expired-claim' });
      board.publish('worker1', {
        type: 'PATCH_SUMMARY',
        content: 'files=a | idea=old | evidence=passed',
        delegation: 'parse',
      });
      board.publish('worker1', {
        type: 'PATCH_SUMMARY',
        content: 'files=a | idea=new | evidence=passed',
        delegation: 'parse',
      });
      now += (input.ticks as number[]).at(-1)! * 1000;
      return sample(
        {
          initial: board.snapshot('worker2'),
          repeat: board.snapshot('worker2'),
          otherReader: board.snapshot('worker3'),
        },
        { persisted: board.history(), at: now },
      );
    }
    throw Error('Unsupported component ' + p.id);
  } finally {
    board.close();
  }
}
