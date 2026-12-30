import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSwarm, planSwarm, type Member } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

test('an author chooses only a profile and a timeout, with a real setup barrier and no implicit finish', async () => {
  const received: string[] = [];
  const profiles = {
    peer: {
      provider: localProvider(),
      executor: scriptExecutor((p) => {
        received.push(JSON.stringify(p.cause));
      }),
    },
  };
  const opts = { profiles, timeout: '5s' as const };
  const ready = Promise.withResolvers<void>();
  let member!: Member;
  const run = await startSwarm(opts, async (swarm) => {
    member = await swarm.spawn({ name: 'passive', profile: 'peer' });
    const group = await swarm.spawn({ name: 'peer', profile: 'peer', count: 2, prompt: null });
    assert.deepEqual(
      group.map((a) => a.name),
      ['peer-0', 'peer-1'],
    );
    await ready.promise;
  });
  assert.equal((await run.snapshot()).target.kind, 'run');
  assert.deepEqual(received, []);
  ready.resolve();
  await run.ready();
  assert.equal(member.name, 'passive');
  const snap = await run.snapshot();
  if (!(snap.state as { quiescent: boolean }).quiescent)
    for await (const f of run.watch(run.run, { after: snap.cursor })) if (f.kind === 'run.quiescent') break;
  assert.deepEqual(received, Array(2).fill(JSON.stringify({ kind: 'start', value: null })));
  assert.equal(((await run.snapshot()).state as { phase: string }).phase, 'open');
  await run.stop();
  const report = await run.result();
  assert.equal(report.outcome, 'cancelled');
  assert.equal(report.resources, 'released');
  assert.equal(report.inventory?.members.length, 3);
});

test('effective budgets are bounded, versioned and checked before allocation', async () => {
  const profiles = { peer: { provider: localProvider(), executor: scriptExecutor(() => {}) } };
  const plan = await planSwarm({ profiles, timeout: '1h', ceiling: { maxConcurrent: 2 } }, async () => {});
  assert.equal(plan.defaultsVersion, 1);
  assert.equal(plan.limits.maxConcurrent, 2);
  assert.equal(plan.limits.maxMembers, 64);
  assert.equal(plan.limits.turnMs, 1800000);
  assert.equal(plan.limits.deadlineMs, 3600000);
  await assert.rejects(
    startSwarm({ profiles, timeout: '5s', maxConcurrent: 3, ceiling: { maxConcurrent: 2 } }, async () => {}),
    { code: 'DENIED' },
  );
});

test('preparation six of eight fails closed and retains an auditable allocation inventory', async () => {
  const provider = localProvider();
  const released = new Set<string>();
  let attempts = 0,
    dispatch = 0;
  const run = await startSwarm(
    {
      profiles: {
        peer: {
          provider: {
            ...provider,
            async allocate(...args) {
              const lease = await provider.allocate(...args);
              if (++attempts === 6) throw Error('private diagnostic');
              return lease;
            },
            async release(lease, req) {
              assert.ok(!released.has(lease.resourceKey));
              released.add(lease.resourceKey);
              return provider.release(lease, req);
            },
          },
          executor: scriptExecutor(() => {
            dispatch++;
          }),
        },
      },
      timeout: '5s',
    },
    async (s) => {
      await s.spawn({ name: 'batch', profile: 'peer', count: 8, prompt: null });
    },
  );
  await assert.rejects(run.ready());
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(dispatch, 0);
  assert.equal(report.resources, 'released');
  assert.equal(report.inventory!.members.length, 6);
  assert.equal(new Set(report.inventory!.members.map((m) => m.operationId)).size, 6);
  assert.ok(report.inventory!.members.every((m) => m.stopped && m.released && released.has(m.agent.id)));
  assert.equal(report.problem?.stage, 'spawn');
  assert.equal(report.problem?.member, 'batch-5');
  assert.equal(JSON.stringify(report).includes('private diagnostic'), false);
  await run.reconcile();
  assert.equal(released.size, 6);
});

test('workspace selections stay inside the named deployment and keep its grant ceiling', async () => {
  const calls: string[] = [];
  const profiles = {
    peer: {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        calls.push('default');
      }),
      workspaces: {
        private: {
          provider: localProvider(),
          executor: scriptExecutor(() => {
            calls.push('private');
          }),
        },
      },
    },
  };
  for (const workspace of ['private', 'unconfigured', '../other', 'constructor', '/absolute']) {
    const run = await startSwarm({ profiles, timeout: '3s', until: 'initial-turns' }, async (s) => {
      await s.spawn({ name: 'check', profile: 'peer', workspace, prompt: null });
    });
    assert.equal((await run.result()).outcome, workspace === 'private' ? 'completed' : 'failed');
  }
  assert.deepEqual(calls, ['private']);
});

test('fixed initial membership rejects duplicate concurrent starts and cannot confuse settlement order', async () => {
  let count = 0;
  const profiles = {
    peer: {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        count++;
      }),
    },
  };
  const run = await startSwarm({ profiles, timeout: '3s', until: 'initial-turns' }, async (s) => {
    const a = await s.spawn({ name: 'one', profile: 'peer' });
    await Promise.all([s.input(a, 'one'), s.input(a, 'other')]);
  });
  assert.equal((await run.result()).outcome, 'failed');
  assert.equal(count, 0);
});

test('fixed membership finishes after serialized hooks, independent of the diagnostic window', async () => {
  const seen = new Set<string>();
  let busy = false;
  const run = await startSwarm(
    {
      profiles: { peer: { provider: localProvider(), executor: scriptExecutor(() => {}) } },
      timeout: '5s',
      window: 1,
      maxConcurrent: 4,
    },
    {
      name: 'fixed',
      until: 'initial-turns',
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer', count: 8, prompt: null });
      },
      async onEvent(_s, event) {
        assert.equal(busy, false);
        busy = true;
        await new Promise((resolve) => setImmediate(resolve));
        if (event.kind === 'settled') {
          assert.ok(event.turn.initial);
          seen.add(event.turn.id);
        }
        busy = false;
      },
      result: () => seen.size,
    },
  );
  assert.equal((await run.result()).result, 8);
});

test('late allocation is visible until reconciliation and released exactly once without dispatch', async () => {
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>(),
    released = Promise.withResolvers<void>();
  const base = localProvider();
  let turns = 0,
    releases = 0;
  const run = await startSwarm(
    {
      timeout: '5s',
      cleanupMs: 50,
      profiles: {
        peer: {
          provider: {
            ...base,
            async allocate(...args) {
              const lease = await base.allocate(...args);
              entered.resolve();
              await resume.promise;
              return lease;
            },
            async release(...args) {
              releases++;
              const status = await base.release(...args);
              released.resolve();
              return status;
            },
          },
          executor: scriptExecutor(() => {
            turns++;
          }),
        },
      },
    },
    async (s) => {
      await s.spawn({ name: 'one', profile: 'peer', prompt: null });
    },
  );
  await entered.promise;
  const stopping = run.stop();
  const before = await run.result();
  assert.equal(before.resources, 'pending');
  const allocation = before.inventory!.members[0];
  assert.equal(allocation.released, false);
  assert.ok(before.unresolved.includes(allocation.agent.id));
  resume.resolve();
  await released.promise;
  await stopping;
  const after = await run.reconcile();
  assert.equal(after.inventory!.members[0].operationId, allocation.operationId);
  assert.equal(after.inventory!.members[0].released, true);
  assert.equal(after.resources, 'released');
  await run.reconcile();
  assert.deepEqual([turns, releases], [0, 1]);
});

test('a rejected or failed executor cannot finish a fixed batch, even with no retained events', async () => {
  for (const mode of ['rejected', 'failed', 'throw', 'unknown']) {
    const executor = scriptExecutor(() => {
      if (mode === 'failed') throw Error('failed');
    });
    if (mode === 'rejected') executor.dispatch = async () => 'rejected';
    if (mode === 'unknown') executor.dispatch = async () => 'unknown';
    const run = await startSwarm(
      { timeout: '2s', window: 1, profiles: { peer: { provider: localProvider(), executor } } },
      {
        name: 'one',
        until: 'initial-turns',
        async setup(s) {
          await s.spawn({ name: 'item', profile: 'peer', prompt: null });
        },
        async onEvent(_, e) {
          if (e.kind === 'settled' && mode === 'throw') throw Error('hook failed');
        },
      },
    );
    const report = await run.result();
    assert.equal(report.outcome, 'failed', mode);
    assert.equal(report.resources, 'released');
  }
});

test('unsupported policy controls and input conditions never silently become ordinary work', async () => {
  const { definePolicy } = await import('@anyswarm/core/build');
  assert.throws(() => definePolicy({ name: 'unknown', async setup() {}, ...{ implicitWake: true } }), {
    code: 'UNSUPPORTED',
  });
  const profiles = { peer: { provider: localProvider(), executor: scriptExecutor(() => {}) } };
  const run = await startSwarm({ profiles, timeout: '3s' }, async (s) => {
    const a = await s.spawn({ profile: 'peer', name: 'one' });
    // A JavaScript caller must not silently lose its delivery constraint.
    await Reflect.apply(s.input, s, [a, 'unconfirmed', { delivery: {} }]);
  });
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal((report.usage as { activations: number }).activations, 0);
});

test('a caught dynamic batch failure compensates the prepared prefix before the policy continues', async () => {
  let calls = 0;
  const released = new Set<string>();
  const provider = localProvider();
  const release = provider.release.bind(provider);
  provider.release = async (...args) => {
    const status = await release(...args);
    released.add(args[0].resourceKey);
    return status;
  };
  const peer = {
    provider,
    executor: scriptExecutor(() => {
      calls++;
    }),
  };
  const run = await startSwarm(
    { profiles: { peer }, timeout: '3s', limits: { maxMembers: 2 } },
    {
      name: 'compensation',
      async setup(s) {
        await s.spawn({ name: 'kept', profile: 'peer' });
      },
      async onEvent(s, e) {
        if (e.kind !== 'open') return;
        await assert.rejects(s.spawn({ name: 'batch', profile: 'peer', count: 2, prompt: null }), {
          code: 'FULL',
        });
        assert.equal(released.size, 1);
        await s.spawn({ name: 'replacement', profile: 'peer' });
        await s.finish('recovered');
      },
    },
  );
  const report = await run.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.result, 'recovered');
  assert.equal(report.inventory?.members.length, 3);
  assert.equal(released.size, 3);
  assert.equal(calls, 0);
});
