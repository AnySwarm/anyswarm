import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler } from '../../src/core/activations/index.js';
import type { Agent, Cursor, Medium, RunRef, Sub } from '../../src/contracts/sdk.js';

const run: RunRef = { kind: 'run', id: 'owner', run: 'owner', generation: 1 };
const medium: Medium = { ...run, kind: 'medium', id: 'board' };
const source = { medium, topic: 'papers' };
const actor = (id: string): Agent => ({ ...run, id, kind: 'agent' });

test('routing survives checkpoint restore, binding replacement and explicit retirement', async () => {
  const empty = '0' as Cursor;
  let probes = 0;
  const versions = new Map<string, number>();
  const unexpected = () => assert.fail('No work has been committed');
  const make = () => new Scheduler({
    run,
    limits: { maxMembers: 32, maxConcurrent: 1, maxQueue: 1, maxSubscriptions: 32, maxActivations: 1,
      maxRedeliveries: 0, turnMs: 1000, deadlineMs: 5000 },
    executor: unexpected, port: unexpected, expired: unexpected, page: unexpected,
    emit() {}, current: () => true,
    version: a => versions.get(a.id) ?? 1,
    position() { probes++; return { after: empty, through: empty }; },
  });
  const original = make();
  const subscribe = (s: Scheduler, id: string): Sub => s.wakeOn(actor(id), { source, after: 'now' });
  const a = subscribe(original, 'a');
  for (const id of ['b', 'c', 'd']) subscribe(original, id);
  const checkpoint = original.checkpoint();
  original.close();
  const restored = make();
  restored.restore(checkpoint);
  function check(expected: number) {
    probes = 0;
    restored.notify(structuredClone(source));
    assert.equal(probes, expected);
  }
  check(4);
  probes = 0;
  restored.notify({ ...source, medium: { ...medium, generation: 2 } });
  restored.notify({ ...source, medium: { ...medium, run: "foreign" } });
  assert.equal(probes, 0);
  await restored.stop(a);
  check(3);
  versions.set('b', 2);
  restored.refresh();
  check(2);
  subscribe(restored, 'b');
  check(3);
  await restored.stop(actor('c'));
  check(2);
  await restored.stop(medium);
  check(0);
  restored.close();
});

test('an unrelated commit does not iterate subscription metadata', () => {
  const empty = '0' as Cursor;
  const unexpected = () => assert.fail('No dispatch');
  const scheduler = new Scheduler({
    run,
    limits: { maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxSubscriptions: 128, maxActivations: 1,
      maxRedeliveries: 0, turnMs: 1000, deadlineMs: 5000 },
    executor: unexpected, port: unexpected, expired: unexpected, page: unexpected,
    emit() {}, current: () => true, version: () => 1,
    position: () => ({ after: empty, through: empty }),
  });
  for (let i = 0; i < 128; i++) {
    scheduler.wakeOn(actor('reader'), { source: { medium, topic: 'topic-' + i }, after: 'now' });
  }
  let reads = 0;
  scheduler.notify({ medium, get topic() { reads++; return 'other'; } });
  assert.ok(reads < 4, 'resolve the audience once, regardless of the number of subscriptions');
  scheduler.close();
});
