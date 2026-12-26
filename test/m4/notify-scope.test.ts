import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Scheduler } from '../../src/core/activations/index.js';
import { Media } from '../../src/media/index.js';

test('F11: only the exact Run and Medium generation can expose a retained-history gap', async t => {
  const run = { kind: 'run', run: 'local', id: 'local', generation: 1 } as const;
  const medium = { kind: 'medium', run: run.id, id: 'board', generation: 2 } as const;
  const source = { medium, topic: 'tasks' };
  const media = new Media({ runId: run.id, retention: 1 });
  media.mount(medium, { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['tasks'] } });
  const facts: string[] = [];
  let probes = 0;
  const unexpected = () => assert.fail('A truncated prefix must not dispatch a turn');
  const scheduler = new Scheduler({
    run,
    limits: {
      maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxSubscriptions: 1, maxActivations: 1,
      maxRedeliveries: 0, turnMs: 1_000, deadlineMs: 5_000,
    },
    executor: unexpected, port: unexpected, expired: unexpected, page: unexpected,
    current: () => true, version: () => 1, reconcileMs: 60_000,
    emit(kind) { facts.push(kind); },
    position(topic, after) {
      probes++;
      return media.position(topic, after);
    },
  });
  t.after(() => { scheduler.close(); media.close(); });
  scheduler.wakeOn({ kind: 'agent', id: 'reader', run: run.id, generation: 1 }, { source, after: 'now' });
  // Hold both notifications while the second real commit trims the first.
  for (const n of [1, 2]) {
    await media.invoke({
      medium, subject: 'host', generation: 1, grantVersion: 0, op: 'append',
      input: { topic: source.topic, data: n }, operationId: 'op-' + n, attemptId: 'try-' + n,
      signal: new AbortController().signal,
    }, 'publish-' + n, () => {});
  }
  const initial = probes;
  scheduler.notify({ ...source, medium: { ...medium, run: 'foreign' } });
  scheduler.notify({ ...source, medium: { ...medium, generation: 1 } });
  assert.equal(probes, initial);
  assert.equal(scheduler.state().subscriptions[0].status, 'live');

  // The gap must be visible during setup, before the initial full scan at open.
  scheduler.notify(structuredClone(source));
  assert.equal(probes, initial + 1);
  assert.equal(scheduler.state().subscriptions[0].status, 'gap');
  scheduler.open();
  scheduler.notify(source);
  await setImmediate();
  assert.equal(facts.filter(kind => kind === 'subscription.gap').length, 1);
  assert.equal(scheduler.state().dispatched, 0);
});
