import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { Scheduler } from '../../src/core/activations/index.js';
import { createHost, type Agent, type Json, type Medium, type Topic } from '../../src/run/index.js';

test('F10: periodic reconciliation recovers a dropped hint once and never revives a revoked subscription', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const notify = Scheduler.prototype.notify;
  let hints = 0;
  // Inject faults only in the post-commit signal. The Medium still commits each
  // write, and the real Host owns subscription identity, authority and polling.
  t.mock.method(Scheduler.prototype, 'notify', function (this: Scheduler, source: Topic) {
    hints++;
    if (hints === 1) return;
    notify.call(this, source);
    notify.call(this, source);
  });

  const id = (requestId: string) => ({ requestId });
  const received: Json[] = [];
  const stages: Json[][] = [];
  async function observe(ticks: number) {
    if (ticks) t.mock.timers.tick(ticks * 100);
    await setImmediate();
    stages.push([...received]);
  }
  const executor = scriptExecutor(async port => {
    if (port.cause.kind !== 'change') throw Error('Unexpected activation');
    const { wake } = port.cause;
    const page = await port.changes(wake, { limit: 16 });
    received.push(...page.items.map(item => item.data));
    await port.ack(wake.subscription, page.proof, id('ack-' + port.activation.id));
  });
  const host = createHost({ reconcileMs: 100, profiles: { reader: { provider: localProvider(), executor } } });
  const spec = { ownership: 'owned', adapter: 'm1.stream', config: { topics: ['work', 'other'] } } as const;
  const grants = [{ topic: 'work', ops: ['read', 'subscribe'] }];
  let reader: Agent, board: Medium, second: Medium;
  const handle = await host.start({
    name: 'dropped-commit-hint',
    async setup(s) {
      board = await s.mount('board', spec, id('board'));
      second = await s.mount('second', spec, id('second'));
      reader = await s.spawn({ name: 'reader', profile: 'reader' }, id('reader'));
      await s.bind(reader, board, grants, { requestId: 'grant', ifVersion: 0 });
      await s.wakeOn(reader, { source: { medium: board, topic: 'work' }, after: 'now' }, id('listen'));
    },
    async controller(c) {
      await setImmediate(); // Drain the initial registration scan before the first commit.
      const write = (m: Medium, topic: string, data: string) => c.invoke(m, 'append', { topic, data }, id(data));
      await write(board, 'work', 'missed');
      await write(board, 'other', 'same-medium');
      await write(second, 'work', 'same-topic');
      await observe(0);
      await observe(1);
      await write(board, 'work', 'immediate');
      await observe(0);
      await observe(3);
      await c.bind(reader, board, [], { requestId: 'revoke', ifVersion: 1 });
      await write(board, 'work', 'after-revoke');
      await observe(2);
      await c.bind(reader, board, grants, { requestId: 'restore', ifVersion: 2 });
      await write(board, 'work', 'after-restore');
      await observe(2);
      await c.finish(null, id('finish'));
    },
  }, null, {
    maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 8,
    maxSubscriptions: 1, maxRedeliveries: 1, deadlineMs: 8000, turnMs: 3000,
  }, id('run'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(hints, 6);
  const both = ['missed', 'immediate'];
  assert.deepEqual(stages, [[], ['missed'], both, both, both, both]);
  const record = openRecord(await handle.exportRecord());
  assert.equal([...record.history({ kind: 'activation.dispatched' })].length, 2);
  assert.equal([...record.history({ kind: 'subscription.acked' })].length, 2);
  assert.equal([...record.history({ kind: 'subscription.cancelled' })].length, 1);
  assert.equal(record.verify().verdict, 'consistent');
});
