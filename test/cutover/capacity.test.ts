import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { localProvider, scriptExecutor, type Executor, type Provider } from '@anyswarm/core/adapters';
import { defineSwarm, type Activation, type Agent, type Program } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';

const req = (requestId: string) => ({ requestId });
const limits = {
  maxMembers: 8, maxConcurrent: 1, maxQueue: 1, maxSubscriptions: 0,
  maxActivations: 1, maxRedeliveries: 0, turnMs: 2000, deadlineMs: 10000,
};
const team: Program<number> = defineSwarm<number>({
  name: 'parallel',
  async setup(env, count) {
    await Promise.all(Array.from({ length: count }, (_, i) =>
      env.spawn({ name: 'agent-' + i, profile: 'p' }, req('member-' + i))));
  },
  async controller(env) { await env.finish(null, req('finished')); },
});

test('a Host bounds resource bursts across Runs independently of activation permits', async () => {
  let preparing = 0, cleaning = 0, opened = 0, released = 0, peakPrepare = 0, peakClean = 0;
  const local = localProvider();
  const provider: Provider = {
    ...local,
    async allocate(...args) {
      peakPrepare = Math.max(++preparing, peakPrepare);
      await setImmediate();
      preparing--;
      opened++;
      return local.allocate(...args);
    },
    async release(...args) {
      peakClean = Math.max(++cleaning, peakClean);
      await setImmediate();
      cleaning--;
      released++;
      return local.release(...args);
    },
  };
  let stopping = 0, peakStop = 0;
  const script = scriptExecutor(() => {});
  const executor: Executor = {
    ...script,
    async stop(...args) {
      peakStop = Math.max(++stopping, peakStop);
      await setImmediate();
      stopping--;
      return script.stop(...args);
    },
  };
  const profiles = { p: { provider, executor } };
  assert.throws(() => createHost({ profiles, maxPreparing: 0 }), /INVALID/);
  assert.throws(() => createHost({ profiles, maxCleaning: -1 }), /INVALID/);
  const host = createHost({ profiles, maxPreparing: 3, maxCleaning: 2 });
  await Promise.all(['a','b'].map(async id => {
    const handle = await host.start(team, 8, limits, req(id));
    const report = await handle.result();
    assert.equal(report.outcome, 'completed');
    assert.equal(report.resources, 'released');
  }));
  assert.equal(peakStop, 2);
  assert.deepEqual({ peakPrepare, peakClean, opened, released }, { peakPrepare: 3, peakClean: 2, opened: 16, released: 16 });
});

test('stop drains ready resources even when allocation stalls, cancels waiters and fences a late return', async () => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  const local = localProvider();
  let opened = 0, released = 0, lookups = 0;
  const provider: Provider = {
    ...local,
    async allocate(...args) {
      const lease = await local.allocate(...args);
      if (++opened === 2) { entered.resolve(); await resume.promise; }
      return lease;
    },
    async find() { lookups++; return 'unknown'; },
    async release(...args) {
      const status = await local.release(...args);
      if (++released === 2) late.resolve();
      return status;
    },
  };
  const host = createHost({ maxPreparing: 1, maxCleaning: 1, cleanupMs: 100,
    profiles: { p: { provider, executor: scriptExecutor(() => {}) } } });
  const handle = await host.start(team, 6, limits, req('cancel'));
  await entered.promise;
  try {
    const receipt = await handle.stop(req('close'));
    assert.equal(receipt.status, 'pending');
    assert.equal(receipt.remaining.length, 1); // Only the in-flight allocation.
    assert.equal((await handle.lookup(req('member-5'))).state, 'rejected');
    assert.equal(lookups, 0);
    assert.equal(released, 1);
  } finally { resume.resolve(); }
  await late.promise;
  await setImmediate();
  assert.equal((await handle.reconcile(req('check'))).resources, 'released');
  assert.equal(opened, 2);
  assert.equal(released, 2);
  assert.equal(lookups, 0);
});

test('one stalled release cannot delay stopping writers in other Runs', async () => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const local = localProvider(), script = scriptExecutor(() => {});
  let stops = 0, releases = 0;
  const provider: Provider = {
    ...local,
    async release(...args) {
      if (++releases === 1) { entered.resolve(); await resume.promise; }
      return local.release(...args);
    },
  };
  const executor: Executor = {
    ...script,
    async stop(...args) { stops++; return script.stop(...args); },
  };
  const host = createHost({ maxCleaning: 1, cleanupMs: 100, profiles: { p: { provider, executor } } });
  const a = await host.start(team, 1, limits, req('first'));
  await entered.promise;
  const b = await host.start(team, 1, limits, req('second'));
  try {
    const report = await b.result();
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'pending');
    assert.equal(stops, 2);
    assert.equal(releases, 1);
  } finally { resume.resolve(); }
  for (const handle of [a, b]) assert.equal((await handle.reconcile(req('retry'))).resources, 'released');
  assert.equal(stops, 2);
  assert.equal(releases, 2);
});

test('operator interrupts and writer stops share Host capacity, fencing even the waiting turns', async () => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  let active = 0, peak = 0, interrupts = 0, stops = 0;
  async function stop() {
    peak = Math.max(peak, ++active);
    entered.resolve();
    await resume.promise;
    active--;
    return 'stopped' as const;
  }
  const executor: Executor = {
    ...scriptExecutor(() => {}),
    async dispatch(_turn, _agent, _cause, _port, signal) {
      signals.push(signal);
      if (signals.length === 2) ready.resolve();
      return 'accepted';
    },
    async status() { return 'busy'; },
    async interrupt() { interrupts++; return stop(); },
    async stop() { stops++; return stop(); },
  };
  const host = createHost({ maxCleaning: 1,
    profiles: { p: { provider: localProvider(), executor, externalControl: true } } });
  async function start(name: string) {
    const work = Promise.withResolvers<{ agent: Agent; turn: Activation }>();
    const handle = await host.start({
      name, async setup(env) {
        const agent = await env.spawn({ name, profile: 'p' }, req('spawn'));
        work.resolve({ agent, turn: await env.activate(agent, null, req('turn')) });
      },
    }, null, limits, req(name));
    return { handle, ...await work.promise };
  }
  const [a, b] = await Promise.all([start('one'), start('two')]);
  await ready.promise;
  const first = a.handle.interrupt(a.agent, a.turn, req('interrupt'));
  await entered.promise;
  const joined = a.handle.interrupt(a.agent, a.turn, req('joined'));
  const second = b.handle.interrupt(b.agent, b.turn, req('interrupt'));
  const retire = a.handle.stopAgent(a.agent, req('retire'));
  try {
    await setImmediate();
    assert.ok(signals.every(s => s.aborted));
    assert.deepEqual({ interrupts, stops }, { interrupts: 1, stops: 0 });
  } finally {
    resume.resolve();
    const receipts = await Promise.all([first, joined, second, retire]);
    await Promise.all([a.handle.stop(req('stop')), b.handle.stop(req('stop'))]);
    assert.ok(receipts.every(r => r.status === 'confirmed'));
  }
  assert.deepEqual({ peak, interrupts, stops }, { peak: 1, interrupts: 2, stops: 2 });
});
