import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { localProvider, scriptExecutor, type Executor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm, type Activation, type Agent, type SafetyEnvelope } from '../../src/build/index.js';
import { createHost, readOnly } from '../../src/run/index.js';

const limits: SafetyEnvelope = {
  maxMembers: 2, maxConcurrent: 2, maxQueue: 4, maxActivations: 8, maxSubscriptions: 0,
  maxRedeliveries: 0, deadlineMs: 10000, turnMs: 5000,
};
const id = (requestId: string) => ({ requestId });

test('operator checks profile, Run, member and exact live turn before interrupting', async t => {
  const ready = Promise.withResolvers<void>();
  const interrupts: string[] = [];
  const active = new Map<string, AbortSignal>();
  const settled = new Map<string, (status: 'settled' | 'failed') => void>();
  const executor: Executor = {
    async open(agent) { return { instance: agent.id, capabilities: [] }; },
    async dispatch(turn, _a, _cause, _port, signal, onSettled) {
      active.set(turn.id, signal);
      settled.set(turn.id, onSettled!);
      if (active.size === 2) ready.resolve();
      return 'accepted';
    },
    async status() { return 'busy'; },
    async interrupt(turn) {
      interrupts.push(turn.id);
      // A native transport can report failure while handling the abort.
      settled.get(turn.id)?.('failed');
      return 'stopped';
    },
    async stop() { return 'stopped'; },
  };
  const profile = { provider: localProvider(), executor, externalInput: true };
  const host = createHost({ profiles: { worker: { ...profile, externalControl: true }, hidden: profile } });
  let worker!: Agent, hidden!: Agent, first!: Activation, other!: Activation;
  const handle = await host.start(defineSwarm({
    name: 'workers',
    async setup(env) {
      worker = await env.spawn({ name: 'one', profile: 'worker' }, id('worker'));
      hidden = await env.spawn({ name: 'two', profile: 'hidden' }, id('hidden'));
      first = await env.activate(worker, null, id('first'));
      other = await env.activate(hidden, null, id('other'));
    },
  }), null, limits, id('run'));
  t.after(async () => { await handle.stop(id('cleanup')); });
  await ready.promise;
  const reader = readOnly(handle);
  assert.ok(!('stopAgent' in reader) && !('interrupt' in reader));
  const state = (await reader.snapshot()).state as { members: (Agent & { activation: Activation })[] };
  assert.deepEqual(state.members.find(m => m.id === worker.id)?.activation, first);
  const turn = async (a: Agent) => ((await reader.snapshot(a)).state as { activation: Activation | null }).activation;
  assert.deepEqual(await turn(hidden), other);

  await assert.rejects(handle.stopAgent(hidden, id('deny-stop')), { code: 'DENIED' });
  await assert.rejects(handle.interrupt(hidden, other, id('deny-int')), { code: 'DENIED' });
  await assert.rejects(handle.interrupt(worker, other, id('sibling')), { code: 'CONFLICT' });
  await assert.rejects(handle.interrupt(worker, { ...first, run: 'foreign' }, id('foreign')), { code: 'DENIED' });
  await assert.rejects(handle.stopAgent({ ...worker, generation: 2 }, id('generation')), { code: 'DENIED' });
  const next = await handle.input(worker, 'second', id('input'));
  await assert.rejects(handle.interrupt(worker, next, id('queued')), { code: 'CONFLICT' });
  assert.equal(interrupts.length, 0);

  const stopFirst = () => handle.interrupt(worker, first, id('first-interrupt'));
  const [receipt, duplicate] = await Promise.all([stopFirst(), stopFirst()]);
  assert.deepEqual(receipt, duplicate);
  assert.equal(receipt.status, 'confirmed');
  assert.deepEqual(interrupts, [first.id]);
  assert.ok(active.get(first.id)?.aborted);
  assert.deepEqual(await turn(worker), next);
  settled.get(first.id)?.('failed');
  assert.deepEqual(await turn(worker), next);
  await assert.rejects(handle.interrupt(worker, first, id('late')), { code: 'CONFLICT' });
  await assert.rejects(handle.interrupt(worker, next, id('first-interrupt')), { code: 'CONFLICT' });
  assert.deepEqual(await stopFirst(), receipt);
  assert.equal(active.get(next.id)?.aborted, false);

  const retired = await handle.stopAgent(worker, id('retire'));
  assert.equal(retired.status, 'confirmed');
  assert.equal(await turn(worker), null);
  assert.deepEqual(await turn(hidden), other);
  assert.equal(active.get(other.id)?.aborted, false);
  await assert.rejects(handle.input(worker, 'late', id('late-input')), { code: 'DENIED' });
  await handle.stop(id('finish'));
  assert.deepEqual(await handle.stopAgent(worker, id('retire')), retired);
  await assert.rejects(handle.stopAgent(worker, id('closed')), { code: 'CLOSING' });
  const record = openRecord(await handle.exportRecord());
  assert.ok([...record.history({ kind: 'activation.cancelled' })].some((x: any) => x.subject?.id === first.id));
  assert.equal([...record.history({ kind: 'activation.failed' })].filter((x: any) => x.subject?.id === first.id).length, 0);
  assert.equal(record.verify().verdict, 'consistent');
  assert.equal([...record.history({ kind: 'operator.interrupt' })].length, 1);
  assert.equal([...record.history({ kind: 'operator.stopAgent' })].length, 1);
});


test('interrupt defers callback and polled terminal states until stop evidence', async t => {
  const cases = [
    { stop: 'stopped' as const, first: 'failed' as const, later: ['settled', 'failed'] as const, observed: 'settled' as const, outcome: 'cancelled' as const },
    { stop: 'unknown' as const, first: 'failed' as const, later: ['settled', 'failed'] as const, observed: 'settled' as const, outcome: 'failed' as const },
    { stop: 'stopped' as const, first: 'settled' as const, later: ['failed', 'settled'] as const, observed: 'failed' as const, outcome: 'cancelled' as const },
    { stop: 'unknown' as const, first: 'settled' as const, later: ['failed', 'settled'] as const, observed: 'failed' as const, outcome: 'settled' as const },
  ];
  for (const scenario of cases) {
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    let callback!: (status: 'settled' | 'failed') => void;
    let interrupting = false;
    const executor: Executor = {
      async open(agent) { return { instance: agent.id, capabilities: [] }; },
      async dispatch(_turn, _a, _cause, _port, _signal, onSettled) {
        callback = onSettled!;
        ready.resolve();
        return 'accepted';
      },
      async status() { return interrupting ? scenario.observed : 'busy'; },
      async interrupt() {
        interrupting = true;
        callback(scenario.first);
        scenario.later.forEach((status, index) => setTimeout(() => callback(status), (index + 1) * 8));
        started.resolve();
        await new Promise(resolve => setTimeout(resolve, 30));
        return scenario.stop;
      },
      async stop() { return 'stopped'; },
    };
    const host = createHost({ profiles: { worker: {
      provider: localProvider(), executor, externalControl: true, externalInput: true,
    } } });
    let agent!: Agent, activation!: Activation;
    const handle = await host.start(defineSwarm({
      name: 'interrupt-race',
      async setup(env) {
        agent = await env.spawn({ name: 'worker', profile: 'worker' }, id('worker'));
        activation = await env.activate(agent, null, id('activation'));
      },
    }), null, { ...limits, deadlineMs: 1000, turnMs: 500 }, id('run'));
    try {
      await ready.promise;
      const receipt = await handle.interrupt(agent, activation, id('interrupt'));
      await started.promise;
      assert.equal(receipt.status, scenario.stop === 'stopped' ? 'confirmed' : 'pending');
      assert.equal(receipt.execution, scenario.stop === 'stopped' ? 'stopped' : 'unknown');
      const memberSnapshot = (await handle.snapshot(agent)).state as { activation: Activation | null };
      assert.equal(memberSnapshot.activation, null);
      const record = openRecord(await handle.exportRecord());
      const terminal = [...record.history({})].filter((x: any) =>
        x.subject?.id === activation.id && /^activation\.(settled|failed|cancelled)$/.test(x.kind));
      assert.equal(terminal.length, 1);
      assert.equal(terminal[0].kind, 'activation.' + scenario.outcome);
    } finally {
      await handle.stop(id('cleanup'));
    }
  }
});

test('unknown termination holds the permit and a pending resource release can be retried', async t => {
  const entered = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const provider = localProvider();
  let releases = 0, calls = 0;
  const host = createHost({ profiles: { worker: {
    externalControl: true,
    externalInput: true,
    provider: {
      ...provider,
      async release(lease, req) {
        if (++releases === 1) return 'unknown';
        return provider.release(lease, req);
      },
    },
    executor: scriptExecutor(async () => {
      calls++;
      if (calls === 1) {
        entered.resolve();
        await settled.promise; // Intentionally ignore interruption until explicitly released.
      } else second.resolve();
    }),
  } } });
  let agent!: Agent, first!: Activation;
  const handle = await host.start(defineSwarm({
    name: 'pending',
    async setup(env) {
      agent = await env.spawn({ name: 'worker', profile: 'worker' }, id('worker'));
      first = await env.activate(agent, 1, id('first'));
      await env.activate(agent, 2, id('second'));
    },
  }), null, { ...limits, maxConcurrent: 1 }, id('run'));
  t.after(async () => { settled.resolve(); await handle.stop(id('cleanup')); });
  await entered.promise;
  const pending = await handle.interrupt(agent, first, id('interrupt'));
  assert.equal(pending.status, 'pending');
  assert.equal(pending.execution, 'unknown');
  assert.deepEqual(pending.remaining, [first.id]);
  assert.equal((await handle.lookup({ operationId: pending.operationId })).state, 'pending');
  await setImmediate();
  assert.equal(calls, 1);
  assert.deepEqual(((await handle.snapshot(agent)).state as { activation: Activation }).activation, first);
  settled.resolve();
  await second.promise;
  await setImmediate();
  const retry = await handle.stopAgent(agent, id('release'));
  assert.equal(retry.status, 'pending');
  assert.equal(retry.execution, 'stopped');
  assert.deepEqual(retry.remaining, [agent.id]);
  assert.equal((await handle.lookup(id('release'))).state, 'pending');
  assert.deepEqual(await handle.stopAgent(agent, id('release')), retry);
  assert.equal(releases, 1);
  assert.equal((await handle.stopAgent(agent, id('retry-release'))).status, 'confirmed');
  assert.equal(releases, 2);
  assert.equal((await handle.stop(id('finish'))).status, 'confirmed');
  assert.equal(openRecord(await handle.exportRecord()).verify().verdict, 'consistent');
});

test('operator must wait for setup and cannot change a durable topology', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-operator-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ready = Promise.withResolvers<Agent>();
  const proceed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<Activation>();
  const host = createHost({
    directory, version: 'v1', durable: true,
    profiles: { worker: {
      provider: localProvider(), externalControl: true,
      executor: scriptExecutor(port => started.resolve(port.activation)),
    } },
  });
  const handle = await host.start(defineSwarm({
    name: 'durable',
    async setup(env) {
      const member = await env.spawn({ name: 'worker', profile: 'worker' }, id('worker'));
      ready.resolve(member);
      await proceed.promise;
      await env.activate(member, null, id('once'));
    },
  }), null, limits, id('run'));
  try {
    const member = await ready.promise;
    await assert.rejects(handle.stopAgent(member, id('early')), { code: 'CLOSING' });
    proceed.resolve();
    const turn = await started.promise;
    await assert.rejects(handle.interrupt(member, turn, id('interrupt')), { code: 'UNSUPPORTED' });
    await assert.rejects(handle.stopAgent(member, id('retire')), { code: 'UNSUPPORTED' });
  } finally {
    proceed.resolve();
    await handle.stop(id('finish'));
  }
});

test('a business status named pending does not turn a committed Medium operation into a stop', async () => {
  const host = createHost({
    profiles: {},
    managed: { board: {
      manifest: { assign: { topic: 'tasks', effect: 'write' } },
      run(tx) {
        tx.put('task', 'pending');
        return { status: 'pending' };
      },
    } },
  });
  const handle = await host.start(defineSwarm({
    name: 'work',
    async setup(env) {
      const board = await env.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, id('board'));
      await env.invoke(board, 'assign', null, id('assign'));
    },
    async controller(env) {
      const receipt = await env.lookup(id('assign'));
      await env.finish(receipt.state, id('finish'));
    },
  }), null, limits, id('run'));
  assert.equal((await handle.result()).result, 'confirmed');
});

test('a fresh interrupt retries a live activation even when the Executor replays request receipts', async t => {
  const seen = new Map<string, 'stopped' | 'unknown'>();
  const busy = Promise.withResolvers<void>();
  let calls = 0;
  const executor: Executor = {
    async open(agent) { return { instance: agent.id, capabilities: [] }; },
    async dispatch() { busy.resolve(); return 'accepted'; },
    async status() { return 'busy'; },
    async interrupt(_, { requestId }) {
      calls++;
      if (!seen.has(requestId)) seen.set(requestId, seen.size === 0 ? 'unknown' : 'stopped');
      return seen.get(requestId)!;
    },
    async stop() { return 'stopped'; },
  };
  const host = createHost({ profiles: { worker: { externalControl: true, provider: localProvider(), executor } } });
  let agent!: Agent, turn!: Activation;
  const handle = await host.start(defineSwarm({
    name: 'interrupt-retry',
    async setup(env) {
      agent = await env.spawn({ name: 'worker', profile: 'worker' }, id('worker'));
      turn = await env.activate(agent, null, id('first'));
    },
  }), null, limits, id('run'));
  t.after(async () => { await handle.stop(id('cleanup')); });
  await busy.promise;
  const attempt = () => handle.interrupt(agent, turn, id('cancel'));
  assert.equal((await attempt()).status, 'pending');
  assert.equal((await attempt()).status, 'pending');
  assert.equal(calls, 1);
  assert.equal((await handle.interrupt(agent, turn, id('retry'))).status, 'confirmed');
  assert.equal(calls, 2);
});

test('an interrupted delegated spawn leaves the preparation queue while another Run still holds it', async () => {
  const started = Promise.withResolvers<void>();
  const blocked = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  let calls = 0, ranNext = false, cancelled = false;
  const local = localProvider();
  const host = createHost({ maxPreparing: 1, profiles: {
    parent: {
      provider: local, externalControl: true,
      executor: scriptExecutor(async port => {
        if (port.activation.id !== first.id) { ranNext = true; return; }
        started.resolve();
        await blocked.promise;
        const pending = port.spawn('lead', id('child'));
        queued.resolve();
        try { await pending; } catch { cancelled = true; }
      }),
    },
    child: {
      delegable: true, executor: scriptExecutor(() => {}),
      provider: {
        ...local,
        async allocate(...args) { calls++; return local.allocate(...args); },
        async find(...args) { calls++; return local.find(...args); },
      },
    },
    blocker: {
      executor: scriptExecutor(() => {}),
      provider: {
        ...local,
        async allocate(...args) { blocked.resolve(); await resume.promise; return local.allocate(...args); },
      },
    },
  } });
  let parent!: Agent, first!: Activation;
  const handle = await host.start({
    name: 'delegation',
    async setup(s) {
      parent = await s.spawn({ name: 'parent', profile: 'parent' }, id('parent'));
      await s.delegate({ name: 'lead', issuer: parent, profile: 'child', childGrants: [],
        maxChildren: 1, allowInitialStart: true }, id('delegate'));
      first = await s.activate(parent, null, id('first'));
      await s.activate(parent, null, id('next'));
    },
  }, null, { ...limits, maxConcurrent: 1 }, id('team'));
  await started.promise;
  const other = await host.start({
    name: 'other',
    async setup(s) { await s.spawn({ name: 'blocking', profile: 'blocker' }, id('blocking')); },
  }, null, limits, id('other'));
  try {
    await queued.promise;
    await handle.interrupt(parent, first, id('interrupt'));
    await setImmediate();
    assert.deepEqual({ cancelled, ranNext, calls }, { cancelled: true, ranNext: true, calls: 0 });
  } finally {
    resume.resolve();
    await setImmediate();
    await Promise.all([handle.stop(id('stop')), other.stop(id('stop'))]);
  }
});
