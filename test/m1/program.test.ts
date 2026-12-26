import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localProvider, scriptExecutor, type Script } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm, type Agent, type AgentPort, type SafetyEnvelope, type Setup } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';

const limits: SafetyEnvelope = {
  maxMembers: 2,
  maxActivations: 8,
  maxConcurrent: 1,
  maxQueue: 4,
  maxSubscriptions: 2,
  maxRedeliveries: 1,
  deadlineMs: 5_000,
  turnMs: 3_000,
};
const request = (requestId: string) => ({ requestId });
const first = (requestId: string) => ({ requestId, ifVersion: 0 });
const board = { ownership: 'owned', adapter: 'm1.stream', config: { topics: ['drafts', 'final'] } } as const;
const finish = { topic: 'final', ops: ['append'] } as const;

// Keep the resource oracle outside Core's bookkeeping and count actual executor entries.
function rig(scripts: Record<string, Script>) {
  const allocations: Agent[] = [];
  const entries: string[] = [];
  const provider = localProvider();
  const allocate = provider.allocate;
  provider.allocate = async (agent, req, signal) => {
    allocations.push(agent);
    return allocate(agent, req, signal);
  };
  const profiles = Object.fromEntries(
    Object.entries(scripts).map(([profile, script]) => {
      const executor = scriptExecutor(script);
      const dispatch = executor.dispatch;
      executor.dispatch = (...args) => {
        entries.push(profile);
        return dispatch(...args);
      };
      return [profile, { provider, executor }];
    }),
  );
  return {
    host: createHost({ profiles }),
    allocations,
    entries,
    async released() {
      for (const a of allocations) assert.deepEqual(await provider.find(a, request('audit')), []);
    },
  };
}

async function publish(port: AgentPort, topic = 'final', data = 'value') {
  const [binding] = await port.bindings();
  return port.invoke(binding.medium, 'append', { topic, data }, request('publish'));
}

test('M1 P01–P02 plan is inert, concurrent start has a single owner and rejects mutation', async () => {
  const r = rig({ worker: p => publish(p) });
  let setups = 0;
  const program = defineSwarm<string>({
    name: 'idempotency',
    async setup(env) {
      setups++;
      const work = await env.mount('work', board, request('mount'));
      const a = await env.spawn({ name: 'a', profile: 'worker' }, request('a'));
      await env.bind(a, work, [finish], first('rights'));
      await env.finishOn({ medium: work, topic: 'final' }, request('finish'));
      await env.activate(a, null, request('start'));
    },
  });
  for (let i = 0; i < 2; i++) {
    const plan = await r.host.plan(program, 'input', limits);
    assert.equal(plan.ok, true);
    assert.ok(plan.blindSpots.length);
  }
  assert.equal(setups, 0);
  assert.equal(r.allocations.length, 0);
  assert.equal(r.entries.length, 0);
  const runs = await Promise.all(
    Array.from({ length: 10 }, () => r.host.start(program, 'input', limits, request('run'))),
  );
  assert.equal(new Set(runs.map(h => h.run.id)).size, 1);
  await assert.rejects(r.host.start(program, 'different', limits, request('run')), { code: 'CONFLICT' });
  assert.equal((await runs[0].result()).outcome, 'completed');
  assert.equal(setups, 1);
  assert.equal(r.allocations.length, 1);
  assert.deepEqual(r.entries, ['worker']);
  await r.released();
});

test('M1 P03 setup holds initial dispatch and its leaked capability expires', async () => {
  const prepared = Promise.withResolvers<Setup>();
  const resume = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const publishNow = Promise.withResolvers<void>();
  const r = rig({
    worker: async p => {
      started.resolve();
      await publishNow.promise;
      await publish(p);
    },
  });
  const program = defineSwarm({
    name: 'barrier',
    async setup(env) {
      const a = await env.spawn({ name: 'a', profile: 'worker' }, request('a'));
      await env.activate(a, null, request('start'));
      prepared.resolve(env);
      await resume.promise;
      const work = await env.mount('work', board, request('mount'));
      await env.bind(a, work, [finish], first('rights'));
      await env.finishOn({ medium: work, topic: 'final' }, request('finish'));
    },
  });
  const run = await r.host.start(program, null, limits, request('run'));
  const stale = await prepared.promise;
  assert.deepEqual(r.entries, []);
  resume.resolve();
  await started.promise;
  await assert.rejects(stale.spawn({ name: 'late', profile: 'worker' }, request('late')), { code: 'CLOSING' });
  publishNow.resolve();
  assert.equal((await run.result()).outcome, 'completed');
  assert.deepEqual(r.entries, ['worker']);
  assert.equal(r.allocations.length, 1);
  await r.released();
});

test('M1 P04 failed setup cleans allocated members without dispatch or second setup', async () => {
  const r = rig({ worker: () => {} });
  const program = defineSwarm({
    name: 'failed',
    async setup(env) {
      const a = await env.spawn({ name: 'a', profile: 'worker' }, request('a'));
      await env.activate(a, null, request('start'));
      throw Error('private-setup-error');
    },
  });
  const run = await r.host.start(program, null, limits, request('run'));
  assert.equal((await run.result()).outcome, 'failed');
  const again = await r.host.start(program, null, limits, request('run'));
  assert.equal(again.run.id, run.run.id);
  assert.ok(!new TextDecoder().decode(await run.exportRecord()).includes('private-setup-error'));
  assert.equal(r.allocations.length, 1);
  assert.deepEqual(r.entries, []);
  await r.released();
});

test('M1 P05 one permit, two members, no observer or controller, attributable final commit', async () => {
  const read: string[] = [];
  const r = rig({
    writer: p => publish(p, 'drafts', 'private-draft'),
    async reviewer(p) {
      if (p.cause.kind !== 'change') throw Error('unexpected dispatch');
      const page = await p.changes(p.cause.wake, { limit: 1 });
      read.push(String(page.items[0].data));
      await publish(p, 'final', page.items[0].id);
    },
  });
  const program = defineSwarm({
    name: 'independent',
    async setup(env) {
      const work = await env.mount('work', board, request('mount'));
      const a = await env.spawn({ name: 'A', profile: 'writer' }, request('a'));
      const b = await env.spawn({ name: 'B', profile: 'reviewer' }, request('b'));
      await env.bind(a, work, [{ topic: 'drafts', ops: ['append'] }], first('writer'));
      await env.bind(b, work, [{ topic: 'drafts', ops: ['subscribe', 'read'] }, finish], first('reviewer'));
      await env.wakeOn(b, { source: { medium: work, topic: 'drafts' }, after: 'now' }, request('wake'));
      await env.finishOn({ medium: work, topic: 'final' }, request('finish'));
      await env.activate(a, 'private-boot-input', request('start'));
    },
  });
  const run = await r.host.start(program, null, limits, request('run'));
  const result = await run.result();
  assert.equal(result.outcome, 'completed');
  assert.equal(result.resources, 'released');
  await r.released();
  assert.deepEqual(r.entries, ['writer', 'reviewer']);
  assert.deepEqual(read, ['private-draft']);
  const bytes = await run.exportRecord();
  assert.doesNotMatch(new TextDecoder().decode(bytes), /private-(?:draft|boot-input)/);
  const archive = openRecord(bytes);
  assert.deepEqual(archive.verify(), { verdict: 'consistent', gaps: [] });
  const [draft, final] = archive.history({ kind: 'medium.committed' });
  const [wake] = archive.history({ kind: 'wake.eligible' });
  const [dispatch] = archive.history({ kind: 'activation.dispatched', actorId: r.allocations[1].id });
  const [seen] = archive.history({ kind: 'medium.read' });
  const [closing] = archive.history({ kind: 'run.closing' });
  for (const [cause, effect] of [
    [draft, wake],
    [wake, dispatch],
    [dispatch, seen],
    [seen, final],
    [final, closing],
  ]) {
    assert.ok(effect.causes.includes(cause.id), `${cause.kind} → ${effect.kind}`);
  }

  // Install a policy around exactly the same setup. Returning from this callback
  // cannot end the Run or become a prerequisite for mediating notifications.
  let observed = 0;
  const supervised = defineSwarm({
    name: 'supervised',
    setup: program.setup,
    async controller(env) {
      const state = await env.snapshot();
      if (state.coverage !== 'complete') throw Error('Missing controller state');
      observed++;
    },
  });
  const second = await r.host.start(supervised, null, limits, request('supervised'));
  assert.equal((await second.result()).outcome, 'completed');
  assert.equal(observed, 1);
  assert.deepEqual(r.entries, ['writer', 'reviewer', 'writer', 'reviewer']);
  assert.deepEqual(read, ['private-draft', 'private-draft']);
  assert.equal(openRecord(await second.exportRecord()).verify().verdict, 'consistent');
  await r.released();
});

test('M1 P06 no seed stays idle to deadline, self-subscriptions and returned controllers do not create work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig({
    async peer(p) {
      const [{ medium }] = await p.bindings();
      await p.wakeOnSelf({ source: { medium, topic: 'drafts' }, after: 'beginning' }, request('listen'));
    },
  });
  for (const size of [0, 2]) {
    const opened = Promise.withResolvers<void>();
    const program = defineSwarm({
      name: 'self',
      async setup(env) {
        const work = await env.mount('work', board, request('mount'));
        for (let i = 0; i < size; i++) {
          const peer = await env.spawn({ name: 'peer' + i, profile: 'peer' }, request('new' + i));
          await env.bind(peer, work, [{ topic: 'drafts', ops: ['read', 'subscribe'] }], first('rights' + i));
          await env.activate(peer, null, request('start' + i));
        }
      },
      async controller() {
        opened.resolve();
      },
    });
    const run = await r.host.start(program, null, limits, request('run' + size));
    await opened.promise;
    // Flush Promise jobs, then advance just the status polling timer for each fixture.
    for (let i = 0; i < 4; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(100);
    }
    assert.equal(r.entries.length, size);
    t.mock.timers.tick(limits.deadlineMs);
    assert.equal((await run.result()).outcome, 'expired');
    assert.equal(r.entries.length, size);
    await r.released();
  }
});

test('M1 P07 stop versus final has one winner in both orders', async () => {
  for (const stopFirst of [true, false]) {
    const ready = Promise.withResolvers<void>();
    const r = rig({
      worker: async (p, signal) => {
        if (stopFirst) {
          ready.resolve();
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          await publish(p);
        } else {
          await publish(p);
          ready.resolve();
        }
      },
    });
    const program = defineSwarm({
      name: 'one-decision',
      async setup(env) {
        const work = await env.mount('work', board, request('mount'));
        const a = await env.spawn({ name: 'a', profile: 'worker' }, request('a'));
        await env.bind(a, work, [finish], first('rights'));
        await env.finishOn({ medium: work, topic: 'final' }, request('finish'));
        await env.activate(a, null, request('start'));
      },
    });
    const run = await r.host.start(program, null, limits, request('run'));
    await ready.promise;
    await run.stop(request('stop'));
    assert.equal((await run.result()).outcome, stopFirst ? 'cancelled' : 'completed');
    const archive = openRecord(await run.exportRecord());
    assert.equal([...archive.history({ kind: 'run.closing' })].length, 1);
    assert.equal([...archive.history({ kind: 'medium.committed' })].length, stopFirst ? 0 : 1);
    await r.released();
  }
});

test('M1 P08 controller failure and pending policy wait cannot strand resources', async () => {
  for (const fail of [true, false]) {
    const entered = Promise.withResolvers<AbortSignal>();
    const r = rig({ idle: () => {} });
    const program = defineSwarm({
      name: 'supervised',
      async setup(env) {
        await env.spawn({ name: 'idle', profile: 'idle' }, request('idle'));
      },
      async controller(env) {
        entered.resolve(env.signal);
        if (fail) throw Error('controller failure');
        await new Promise<void>(resolve => env.signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    });
    const run = await r.host.start(program, null, limits, request('run'));
    const signal = await entered.promise;
    if (!fail) await run.stop(request('stop'));
    assert.equal((await run.result()).outcome, fail ? 'failed' : 'cancelled');
    assert.ok(signal.aborted);
    await r.released();
  }
});

test('P01 E02: plan, live state and export agree on effective limits and verified capabilities', async () => {
  const host = createHost({ profiles: {}, cleanupMs: 1400, reconcileMs: 75, retention: 42 });
  const program = defineSwarm({
    name: 'effective',
    async setup(env) {
      const work = await env.mount('work', board, request('work'));
      await env.finishOn({ medium: work, topic: 'final' }, request('rule'));
      await env.invoke(work, 'append', { topic: 'final', data: null }, request('final'));
    },
  });
  const options = { ...limits, extra: 'private extra option' };
  const plan = await host.plan(program, null, options);
  const handle = await host.start(program, null, options, request('run'));
  await handle.result();
  const state = (await handle.snapshot()).state as { limits: unknown };
  const bytes = new TextDecoder().decode(await handle.exportRecord());
  const archive = JSON.parse(bytes);
  assert.deepEqual(plan.effective, {
    ...limits,
    cleanupMs: 1400,
    reconcileMs: 75,
    retention: 42,
    pageItems: 16,
    pageBytes: 65536,
  });
  assert.deepEqual(state.limits, plan.effective);
  assert.deepEqual(archive.limits, plan.effective);
  assert.notEqual(archive.programVersion, 'unversioned');
  assert.ok(archive.capabilities.includes('atomicReceipt'));
  assert.doesNotMatch(bytes, /private extra option/);
});

test('M01: live lookups bind a confirmed write to its Medium and version', async () => {
  const host = createHost({ profiles: {} });
  const handle = await host.start(
    {
      name: 'receipt',
      async setup(env) {
        const work = await env.mount('work', board, request('mount'));
        await env.finishOn({ medium: work, topic: 'final' }, request('rule'));
        await env.invoke(work, 'append', { topic: 'final', data: 1 }, request('publish'));
      },
    },
    null,
    limits,
    request('run'),
  );
  const result = await handle.result();
  const receipt = await handle.lookup(request('publish'));
  assert.equal(receipt.target?.id, (await handle.lookup(request('mount'))).target?.id);
  assert.equal(receipt.version, (result.result as { cursor: string }).cursor);
  assert.equal(receipt.receiptRef, receipt.operationId);
  assert.deepEqual(await handle.lookup({ operationId: receipt.operationId }), receipt);
});
