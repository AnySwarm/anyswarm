import test from 'node:test';
import assert from 'node:assert/strict';
import { localProvider, scriptExecutor, type Lease, type Provider } from '../../src/adapters/index.js';
import { defineSwarm, type Agent, type Medium, type SafetyEnvelope } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';

const limits: SafetyEnvelope = {
  maxMembers: 4,
  maxConcurrent: 1,
  maxActivations: 20,
  maxQueue: 4,
  maxSubscriptions: 8,
  maxRedeliveries: 2,
  deadlineMs: 5000,
  turnMs: 3000,
};
const id = (requestId: string) => ({ requestId });
const one = defineSwarm({
  name: 'one',
  async setup(env) {
    const a = await env.spawn({ name: 'a', profile: 'p' }, id('a'));
    await env.activate(a, null, id('boot'));
  },
});

function probe() {
  const inventory = new Set<string>();
  const allocations: string[] = [];
  const releases: string[] = [];
  const local = localProvider();
  const provider: Provider = {
    ...local,
    async allocate(agent, req, signal) {
      allocations.push(agent.id);
      const lease = await local.allocate(agent, req, signal);
      inventory.add(lease.resourceKey);
      return lease;
    },
    async release(lease, req) {
      releases.push(lease.resourceKey);
      const result = await local.release(lease, req);
      if (result === 'released') inventory.delete(lease.resourceKey);
      return result;
    },
  };
  return { provider, inventory, allocations, releases };
}

test('R01: missing creation or executor capabilities prevent all dispatches', async () => {
  for (const requirement of ['isolatedWrites', 'boundedStop'] as const) {
    const p = probe();
    let turns = 0;
    const host = createHost({ profiles: { p: { provider: p.provider, executor: scriptExecutor(() => turns++) } } });
    let code: string | undefined;
    const run = await host.start(
      defineSwarm({
        name: 'unsupported',
        async setup(env) {
          try {
            const a = await env.spawn({ name: 'a', profile: 'p', requires: [requirement] }, id('a'));
            await env.activate(a, null, id('boot'));
          } catch (e) {
            code = (e as { code: string }).code;
            throw e;
          }
        },
      }),
      null,
      limits,
      id('start'),
    );
    assert.equal((await run.result()).outcome, 'failed');
    assert.equal(code, 'UNSUPPORTED');
    assert.equal(turns, 0);
    assert.equal(p.allocations.length, requirement === 'isolatedWrites' ? 0 : 1);
    assert.equal(p.inventory.size, 0);
  }
});

test('R02: late ownership stays fenced and ambiguous resources are not deleted', async () => {
  const p = probe();
  const entered = Promise.withResolvers<void>();
  const returning = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let turns = 0;
  const executor = scriptExecutor(() => turns++);
  const provider: Provider = {
    ...p.provider,
    async allocate(a, req, signal) {
      const lease = await p.provider.allocate(a, req, signal);
      entered.resolve();
      await returning.promise;
      return lease;
    },
    async release(l, req) {
      const result = await p.provider.release(l, req);
      released.resolve();
      return result;
    },
  };
  const host = createHost({ profiles: { p: { provider, executor } }, cleanupMs: 50 });
  const run = await host.start(one, null, limits, id('start'));
  await entered.promise;
  const stopping = run.stop(id('stop'));
  const before = await run.result();
  assert.equal(before.resources, 'pending');
  assert.equal(p.inventory.size, 1);
  returning.resolve();
  await released.promise;
  await stopping;
  const after = await run.reconcile(id('review'));
  assert.equal(after.resources, 'released');
  assert.equal(after.outcome, before.outcome);
  assert.equal(p.inventory.size, 0);

  const candidates: Lease[] = ['local', 'foreign'].map(resourceKey => ({
    provider: 'pool',
    deployment: 'node',
    resourceKey,
    generation: 1,
  }));
  let queries = 0;
  const uncertain = createHost({
    profiles: {
      p: {
        executor,
        provider: {
          ...p.provider,
          async allocate() {
            throw Error('response lost');
          },
          async find() {
            queries++;
            return candidates;
          },
        },
      },
    },
  });
  const failed = await uncertain.start(one, null, limits, id('uncertain'));
  assert.equal((await failed.result()).resources, 'pending');
  assert.ok(queries > 0);
  assert.deepEqual(p.releases, p.allocations);
  assert.equal(turns, 0);
});

test('R03: stop bypasses a saturated input queue and an unresponsive read, without publishing live files', async () => {
  const p = probe();
  const started = Promise.withResolvers<void>();
  const finishRead = Promise.withResolvers<void>();
  let turns = 0,
    freezes = 0,
    publishes = 0;
  let actor!: Agent, remote!: Medium;
  const host = createHost({
    profiles: {
      p: {
        provider: p.provider,
        externalInput: true,
        executor: scriptExecutor(async port => {
          turns++;
          await port.invoke(remote, 'fetch', null, id('read'));
        }),
        artifacts: {
          async freeze() {
            freezes++;
            return { snapshotId: 'one' };
          },
          async publish() {
            publishes++;
            return { ref: 'art', digest: 'digest' };
          },
        },
      },
    },
    attached: {
      slow: () => ({
        capabilities: [],
        manifest: { fetch: { topic: 'work', effect: 'read' } },
        async invoke() {
          started.resolve();
          await finishRead.promise;
          return { value: null, effect: 'none' };
        },
        async disconnect() {},
      }),
    },
  });
  const run = await host.start(
    defineSwarm({
      name: 'unavailable',
      async setup(env) {
        remote = await env.mount('remote', { adapter: 'slow', ownership: 'attached', config: {} }, id('mount'));
        actor = await env.spawn({ name: 'a', profile: 'p' }, id('a'));
        await env.bind(actor, remote, [{ topic: 'work', ops: ['fetch'] }], { requestId: 'bind', ifVersion: 0 });
        await env.activate(actor, null, id('boot'));
      },
    }),
    null,
    { ...limits, maxQueue: 1 },
    id('start'),
  );
  await started.promise;
  try {
    await run.input(actor, 'pending', id('pending'));
    await assert.rejects(run.input(actor, 'over', id('over')), { code: 'FULL' });
    await run.stop(id('stop'));
    const report = await run.result();
    assert.equal(report.execution, 'unknown');
    assert.equal(report.resources, 'pending');
    assert.equal(report.artifacts, 'incomplete');
    assert.equal(p.inventory.size, 1);
    assert.equal(turns, 1);
    assert.equal(freezes, 0);
    assert.equal(publishes, 0);
  } finally {
    finishRead.resolve();
  }
});

test('R04: disconnect external mounts and retry only the owned lease', async () => {
  const p = probe();
  const ready = Promise.withResolvers<void>();
  let releases = 0,
    disconnections = 0;
  const host = createHost({
    profiles: {
      p: {
        provider: {
          ...p.provider,
          async release(lease, req) {
            if (++releases === 1) return 'unknown';
            return p.provider.release(lease, req);
          },
        },
        executor: scriptExecutor(() => ready.resolve()),
      },
    },
    attached: {
      external: () => ({
        capabilities: [],
        manifest: { query: { effect: 'read', topic: 'work' } },
        async invoke() {
          throw Error('must not read');
        },
        async disconnect() {
          disconnections++;
        },
      }),
    },
  });
  const run = await host.start(
    defineSwarm({
      name: 'mixed',
      async setup(env) {
        await env.mount(
          'local',
          { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['work'] } },
          id('local'),
        );
        await env.mount('outside', { adapter: 'external', ownership: 'attached', config: {} }, id('external'));
        await one.setup(env, null);
      },
    }),
    null,
    limits,
    id('start'),
  );
  await ready.promise;
  await run.stop(id('stop'));
  const before = await run.result();
  assert.equal(before.resources, 'pending');
  assert.equal(p.inventory.size, 1);
  const after = await run.reconcile(id('review'));
  assert.equal(after.resources, 'released');
  assert.equal(after.outcome, before.outcome);
  assert.equal(p.inventory.size, 0);
  assert.equal(disconnections, 1);
  assert.equal(releases, 2);
});

test('R05: retry an uncertain publish with the same frozen snapshot and intent', async () => {
  const p = probe();
  const ready = Promise.withResolvers<void>();
  let turns = 0,
    freezes = 0;
  const publishes: [string, string][] = [];
  const host = createHost({
    profiles: {
      p: {
        provider: p.provider,
        executor: scriptExecutor(() => {
          turns++;
          ready.resolve();
        }),
        artifacts: {
          async freeze() {
            freezes++;
            return { snapshotId: 'frozen' };
          },
          async publish(snapshot, req) {
            publishes.push([snapshot, req.requestId]);
            return publishes.length === 1 ? 'unknown' : { ref: 'accepted', digest: 'content-digest' };
          },
        },
      },
    },
  });
  const run = await host.start(one, null, limits, id('start'));
  await ready.promise;
  await run.stop(id('stop'));
  const before = await run.result();
  assert.equal(before.execution, 'stopped');
  assert.equal(before.artifacts, 'incomplete');
  assert.equal(p.inventory.size, 1);
  const after = await run.reconcile(id('review'));
  assert.equal(after.artifacts, 'published');
  assert.equal(after.resources, 'released');
  assert.equal(after.outcome, before.outcome);
  assert.equal(freezes, 1);
  assert.equal(publishes.length, 2);
  assert.deepEqual(publishes[0], publishes[1]);
  assert.equal(p.inventory.size, 0);
  assert.equal(turns, 1);
});

test('R06: swap the same Program across hosts and mix drivers within a Run', async () => {
  const program = defineSwarm({
    name: 'mixed-drivers',
    async setup(env) {
      for (const name of ['left', 'right']) {
        const actor = await env.spawn({ name, profile: name }, id('new-' + name));
        await env.activate(actor, name, id('boot-' + name));
      }
    },
  });
  for (const reverse of [false, true]) {
    const first = probe(),
      second = probe();
    const observed: unknown[] = [];
    const done = Promise.withResolvers<void>();
    const profile = (label: string, provider: Provider) => ({
      provider,
      executor: scriptExecutor(port => {
        if (port.cause.kind === 'start') observed.push([label, port.cause.value, port.self.id]);
        if (observed.length === 2) done.resolve();
      }),
    });
    const x = profile('x', first.provider),
      y = profile('y', second.provider);
    const host = createHost({ profiles: { left: reverse ? y : x, right: reverse ? x : y } });
    const run = await host.start(program, null, limits, id('start'));
    await done.promise;
    await run.stop(id('stop'));
    assert.equal((await run.result()).resources, 'released');
    const left = ['x', 'left', first.allocations[0]],
      right = ['y', 'right', second.allocations[0]];
    assert.deepEqual(
      observed,
      reverse
        ? [
            ['y', 'left', second.allocations[0]],
            ['x', 'right', first.allocations[0]],
          ]
        : [left, right],
    );
    assert.equal(first.allocations.length, 1);
    assert.equal(second.allocations.length, 1);
    assert.equal(first.inventory.size + second.inventory.size, 0);
  }
});
