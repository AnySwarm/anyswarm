import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm, type Medium } from '../../src/build/index.js';
import { Media } from '../../src/media/index.js';
import { createHost } from '../../src/run/index.js';

const id = (requestId: string) => ({ requestId });

test('F09: unrelated commits do not probe subscriptions and a matching commit wakes every reader once', async t => {
  const position = t.mock.method(Media.prototype, 'position');
  const readers = 4;
  const agents: string[] = [];
  const delivered: string[] = [];
  const unrelated: number[] = [];
  let initial = 0;
  let work: Medium;

  const executor = scriptExecutor(async port => {
    assert.equal(port.cause.kind, 'change');
    const wake = port.cause.wake;
    assert.deepEqual(wake.source, { medium: work, topic: 'tasks' });
    const page = await port.changes(wake, { limit: 2 });
    assert.deepEqual(page.items.map(item => item.data), ['target']);
    await port.ack(wake.subscription, page.proof, id('ack'));
    delivered.push(port.self.id);
  });
  // No periodic reconciliation within the deadline can mask a missing notification.
  const host = createHost({ reconcileMs: 60_000, profiles: { reader: { provider: localProvider(), executor } } });
  const program = defineSwarm<null>({
    name: 'notification-scope',
    async setup(env) {
      const stream = { adapter: 'm1.stream', ownership: 'owned' as const, config: { topics: ['tasks', 'answers'] } };
      work = await env.mount('work', stream, id('work'));
      const other = await env.mount('other', stream, id('other'));
      for (let i = 0; i < readers; i++) {
        const name = 'reader-' + i;
        const agent = await env.spawn({ name, profile: 'reader' }, id(name));
        agents.push(agent.id);
        await env.bind(agent, work, [{ topic: 'tasks', ops: ['read', 'subscribe'] }],
          { requestId: 'bind-' + i, ifVersion: 0 });
        await env.wakeOn(agent, { source: { medium: work, topic: 'tasks' }, after: 'now' }, id('sub-' + i));
      }
      // No open(), dispatch, poll or binding mutation inside this measurement.
      initial = position.mock.callCount();
      for (let i = 0; i < 3; i++) {
        const before = position.mock.callCount();
        await env.invoke(work, 'append', { topic: 'answers', data: i }, id('other-topic-' + i));
        const between = position.mock.callCount();
        await env.invoke(other, 'append', { topic: 'tasks', data: i }, id('other-medium-' + i));
        unrelated.push(between - before, position.mock.callCount() - between);
      }
    },
    async controller(admin) {
      // The matching write happens after open() so its initial scan cannot deliver the work.
      const { cursor } = await admin.snapshot();
      const receipt = await admin.invoke(work, 'append', { topic: 'tasks', data: 'target' }, id('target'));
      let committed = false;
      for await (const event of admin.watch(admin.run, { after: cursor, signal: admin.signal })) {
        if (event.kind === 'medium.committed' && event.operationId === receipt.operationId) committed = true;
        if (committed && event.kind === 'run.quiescent') return admin.finish(null, id('done'));
      }
    },
  });
  const handle = await host.start(program, null, {
    maxMembers: readers, maxConcurrent: 2, maxQueue: readers, maxSubscriptions: readers,
    maxActivations: readers + 1, maxRedeliveries: 1, turnMs: 2_000, deadlineMs: 5_000,
  }, id('notify'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.deepEqual(delivered.sort(), agents.sort());
  const record = openRecord(await handle.exportRecord());
  const count = (kind: string) => [...record.history({ kind })].length;
  assert.equal(count('medium.committed'), 7);
  assert.equal(count('wake.eligible'), readers);
  assert.equal(count('activation.dispatched'), readers);
  assert.equal(count('subscription.acked'), readers);
  assert.equal(count('activation.failed'), 0);
  assert.ok(initial >= readers, 'position spy must observe registration');
  assert.deepEqual(unrelated, [0, 0, 0, 0, 0, 0], 'position probes per unrelated commit');
});
