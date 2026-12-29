import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as drain } from 'node:timers/promises';
import { createHost } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { autonomousProgram } from '../examples/swarm-program/expressiveness/reference/agensh/autonomous.js';
import { RunClock } from '../examples/swarm-program/expressiveness/reference/agensh/control.js';

const context = () => ({
  capabilities: [],
  manifest: Object.fromEntries(['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'].map(op =>
    [op, { topic: 'state', effect: ['publish', 'retire'].includes(op) ? 'write' as const : 'read' as const }])),
  invoke: async () => ({ value: null, effect: 'none' as const }),
  disconnect: async () => {},
});

test('Agensh deadline uses serial Host clock even when diagnostic history has rolled over', async (t) => {
  let at = 0;
  const order: string[] = [];
  const topology = autonomousProgram({
    clock: new RunClock(0, 3_600_000), now: () => at, tickMs: 100_000, staggerMs: 0,
    initial: [{ slot: 's', account: 's-g1', generation: 1, profile: 'peer', kickoff: 'Choose useful work' }],
    onMember() {}, retired: async () => false, replace: async () => undefined, dispatch: async () => {},
    freeze: async () => { order.push('freeze'); return { head: 'immutable-main' }; },
    closed: async () => { order.push('revoke'); },
  });
  const h = await createHost({ window: 1, attached: { context }, profiles: {
    peer: { provider: localProvider(), executor: scriptExecutor(async () => { order.push('work'); }) },
  } }).start(topology.program, null, {
    maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 4,
    maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 1000, deadlineMs: 3000,
  }, { requestId: 'agensh-serial' });
  t.after(() => h.stop({ requestId: 'cleanup' }));
  for (let i = 0; i < 6; i++) { await drain(); await h.tick(); }
  assert.equal(topology.seats.get('s')?.busy, false);
  at = 3_600_000;
  await h.tick();
  const report = await h.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.deepEqual(order, ['work', 'freeze', 'revoke']);
});

for (const mode of ['cancelled', 'unknown', 'unconfirmed-stop'] as const)
  test('Agensh never replaces a generation after ' + mode, async () => {
    let replacements = 0;
    const topology = autonomousProgram({
      clock: new RunClock(0, 3_600_000), now: () => 0, tickMs: 1, staggerMs: 0,
      initial: [{ slot: 's', account: 's-g1', generation: 1, profile: 'peer', kickoff: 'Work' }],
      onMember() {}, retired: async () => true,
      replace: async () => { replacements++; return undefined; }, dispatch: async () => {},
    });
    const executor = scriptExecutor(async () => {});
    if (mode === 'unknown') executor.dispatch = async () => 'unknown';
    if (mode === 'cancelled') {
      executor.dispatch = async () => 'accepted';
      executor.status = async () => 'busy';
      executor.interrupt = async () => 'stopped';
    }
    if (mode === 'unconfirmed-stop') executor.stop = async () => 'unknown';
    const h = await createHost({ cleanupMs: 30, window: 1, attached: { context }, profiles: {
      peer: { provider: localProvider(), executor },
    } }).start(topology.program, null, {
      maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 4,
      maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 30, deadlineMs: 1000,
    }, { requestId: mode });
    const report = await h.result();
    assert.equal(report.outcome, 'failed');
    assert.equal(replacements, 0);
    if (mode === 'unconfirmed-stop') assert.equal(report.resources, 'pending');
    else assert.equal(report.resources, 'released');
  });

test('Agensh durable reservations retain unknown input and refund only a refused prefix', async () => {
  const { EventInbox } = await import('../examples/swarm-program/expressiveness/reference/agensh/delivery.js');
  const inbox = new EventInbox(':memory:', () => 1000);
  try {
    inbox.push({ id: 'a', kind: 'dm', text: 'private-a' });
    inbox.push({ id: 'b', kind: 'post', text: 'public-b' });
    inbox.reserve(['a']);
    assert.deepEqual(inbox.states().map(row => [row.event, row.state]), [['a', 'admitted'], ['b', 'pending']]);
    inbox.refused(['a']);
    assert.deepEqual(inbox.states().map(row => [row.event, row.state]), [['a', 'failed'], ['b', 'pending']]);
    inbox.reserve(['a']);
    assert.equal(await inbox.deliver(async events => {
      assert.deepEqual(events.map(event => event.id), ['b']);
    }, true, { confirmation: 'recipient' }), true);
    assert.deepEqual(inbox.states().map(row => [row.event, row.state]), [['a', 'admitted'], ['b', 'admitted']]);
    inbox.acknowledge(['a']);
    assert.deepEqual(inbox.states().map(row => [row.event, row.state]), [['a', 'sent'], ['b', 'admitted']]);
  } finally { inbox.close(); }
});

test('Agensh rejected kickoff retries a new logical command without losing the seat', async (t) => {
  let at = 0, attempts = 0, ran = 0;
  const topology = autonomousProgram({
    clock: new RunClock(0, 3_600_000), now: () => at, tickMs: 100_000, staggerMs: 0,
    initial: [{ slot: 's', account: 's-g1', generation: 1, profile: 'peer', kickoff: 'Work' }],
    onMember() {}, retired: async () => false, replace: async () => undefined, dispatch: async () => {},
  });
  const executor = scriptExecutor(async () => { ran++; });
  const dispatch = executor.dispatch;
  executor.dispatch = (...args) => ++attempts === 1 ? Promise.resolve('rejected') : dispatch(...args);
  const h = await createHost({ attached: { context }, profiles: { peer: { provider: localProvider(), executor } } })
    .start(topology.program, null, { maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 4,
      maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 1000, deadlineMs: 3000 }, { requestId: 'retry' });
  t.after(() => h.stop({ requestId: 'cleanup' }));
  for (let i = 0; i < 6; i++) await drain();
  assert.equal(ran, 0);
  at = 1;
  for (let i = 0; i < 6; i++) { await h.tick(); await drain(); }
  assert.equal(ran, 1);
  assert.equal(attempts, 2);
  assert.equal(topology.seats.get('s')?.busy, false);
});
