import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as drain } from 'node:timers/promises';
import { startSwarm, type Member, type Swarm, type Turn } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const peer = () => ({ provider: localProvider(), executor: scriptExecutor(() => {}) });

test('uncertain reservation keeps its original Turn pending and cannot admit the same batch again', async () => {
  for (const mode of ['full-refund-fails', 'unknown', 'async'] as const) {
    let member!: Member;
    const turns: Turn[] = [];
    let executed = 0;
    let committed = 0;
    let idle: boolean | undefined;
    const run = await startSwarm(
      {
        profiles: {
          peer: {
            provider: localProvider(),
            executor: scriptExecutor(() => {
              executed++;
            }),
          },
        },
        timeout: '3s',
      },
      {
        name: mode,
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, e) {
          if (e.kind !== 'open') return;
          const token = s.delivery({
            id: 'batch',
            recipient: member,
            reserve(t) {
              turns.push(t);
              if (mode === 'async') return new Promise<void>(() => {});
              throw Object.assign(Error(mode), { code: mode === 'unknown' ? 'UNKNOWN' : 'FULL' });
            },
            refused() {
              throw Error('refund uncertain');
            },
            settled() {
              committed++;
            },
          });
          await assert.rejects(s.input(member, 'data', { key: 'v1', delivery: token, ifIdle: true }), {
            code: 'UNKNOWN',
          });
          idle = s.idle(member);
          await assert.rejects(s.input(member, 'data', { key: 'v1', delivery: token, ifIdle: true }), {
            code: 'UNKNOWN',
          });
          assert.equal(await s.input(member, 'other', { key: 'v2', ifIdle: true }), null);
          await s.finish(null);
        },
      },
    );
    const report = await run.result();
    assert.equal(executed, 0, mode);
    assert.equal(committed, 0, mode);
    assert.equal(idle, false, mode);
    assert.equal(turns.length, 1, mode);
    assert.deepEqual(report.pendingDeliveries, [turns[0].id], mode);
    assert.ok(report.unresolved.includes(turns[0].id), mode);
  }
});

test('confirmed reservation rollback releases the exact token and failed executor rollback stays unresolved', async () => {
  for (const mode of ['reserve-refund', 'dispatch-refund'] as const) {
    let member!: Member;
    let reserves = 0;
    let refunds = 0;
    let executions = 0;
    let original!: Turn;
    const executor = scriptExecutor(() => {
      executions++;
    });
    if (mode === 'dispatch-refund') executor.dispatch = async () => 'rejected';
    const run = await startSwarm(
      { profiles: { peer: { provider: localProvider(), executor } }, timeout: '3s' },
      {
        name: mode,
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, event) {
          if (event.kind === 'open') {
            const token = s.delivery({
              id: 'mail',
              recipient: member,
              reserve(turn) {
                reserves++;
                original = turn;
                if (mode === 'reserve-refund' && reserves === 1)
                  throw Object.assign(Error('full'), { code: 'FULL' });
              },
              refused() {
                refunds++;
                if (mode === 'dispatch-refund') throw Error('refund uncertain');
              },
              settled() {},
            });
            if (mode === 'reserve-refund') {
              await assert.rejects(s.input(member, 'data', { key: 'v1', delivery: token }), { code: 'FULL' });
              assert.equal(s.idle(member), true);
            }
            await s.input(member, 'data', { key: 'v1', delivery: token });
          } else if (event.kind === 'settled') await s.finish(null);
        },
      },
    );
    const report = await run.result();
    assert.equal(reserves, mode === 'reserve-refund' ? 2 : 1);
    assert.equal(refunds, 1);
    assert.equal(executions, mode === 'reserve-refund' ? 1 : 0);
    if (mode === 'dispatch-refund') {
      assert.ok(report.unresolved.includes(original.id));
      assert.deepEqual(report.pendingDeliveries, [original.id]);
    } else {
      assert.deepEqual(report.unresolved, []);
      assert.equal(report.pendingDeliveries, undefined);
      assert.equal(report.outcome, 'completed');
    }
  }
});

test('stopped or expired setup cannot register an attached watcher after it resumes', async () => {
  for (const mode of ['stop', 'deadline'] as const) {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const steps: string[] = [];
    const { defineMedium } = await import('@anyswarm/core');
    const mail = defineMedium({
      name: 'mail',
      attached: 'mail',
      tools: [],
      grants: [{ topic: 'state', ops: ['read'] }],
      watch() {
        steps.push('watch');
        return () => {
          steps.push('unwatch');
        };
      },
      connect: () => {
        steps.push('connect');
        return {
          manifest: { read: { topic: 'state', effect: 'read' as const } },
          capabilities: [],
          async disconnect() {
            steps.push('disconnect');
          },
          async invoke() {
            throw Error('unused');
          },
        };
      },
    });
    const run = await startSwarm(
      { profiles: { peer: peer() }, timeout: mode === 'deadline' ? 40 : '3s' },
      {
        name: 'late-watch',
        changes: [mail],
        async setup(s) {
          await s.spawn({ name: 'peer', profile: 'peer', use: [mail] });
          started.resolve();
          await resume.promise;
        },
        async onEvent() {},
      },
    );
    await started.promise;
    if (mode === 'stop') await run.stop();
    const report = await run.result();
    resume.resolve();
    await drain();
    assert.equal(report.resources, 'released');
    assert.deepEqual(steps, ['connect', 'disconnect'], mode);
  }
});

test('manual ticks finish only when called back and reject both queued and active waiters on external stop', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const run = await startSwarm(
    { profiles: { peer: peer() }, timeout: '3s' },
    {
      name: 'tick-stop',
      tickMs: 100000,
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(_s, e) {
        if (e.kind === 'tick') {
          calls++;
          entered.resolve();
          await release.promise;
        }
      },
    },
  );
  await run.ready();
  const first = assert.rejects(run.tick(), { code: 'CLOSING' });
  await entered.promise;
  const second = assert.rejects(run.tick(), { code: 'CLOSING' });
  await run.stop();
  await Promise.race([
    Promise.all([first, second]),
    new Promise((_, reject) => setTimeout(() => reject(Error('tick waiter survived stop')), 100)),
  ]);
  release.resolve();
  await drain();
  assert.equal(calls, 1);
  assert.equal((await run.result()).resources, 'released');
});

test('queue capacity refusal never enters reservation and preserves its token for a later input', async () => {
  let blocked!: Member, recipient!: Member;
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let reserves = 0,
    completed = 0;
  const run = await startSwarm(
    {
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(async (p) => {
            if (p.self.id === blocked.id) {
              started.resolve();
              await release.promise;
            }
          }),
        },
      },
      timeout: '3s',
      maxConcurrent: 1,
      limits: { maxQueue: 1 },
    },
    {
      name: 'capacity-before-reserve',
      async setup(s) {
        blocked = await s.spawn({ name: 'blocked', profile: 'peer' });
        recipient = await s.spawn({ name: 'recipient', profile: 'peer' });
      },
      async onEvent(s, e) {
        if (e.kind === 'open') {
          await s.input(blocked, null);
          await started.promise;
          const token = s.delivery({
            id: 'mail',
            recipient,
            reserve() {
              reserves++;
            },
            refused() {},
            settled() {},
          });
          await s.input(blocked, 'queued');
          await assert.rejects(s.input(recipient, 'mail', { delivery: token }), { code: 'FULL' });
          assert.equal(reserves, 0);
          release.resolve();
          while (!s.idle(blocked)) await drain();
          await s.input(recipient, 'mail', { delivery: token });
        } else if (e.kind === 'settled') {
          completed++;
          if (completed === 3) await s.finish(null);
        }
      },
    },
  );
  assert.equal((await run.result()).outcome, 'completed');
  assert.equal(reserves, 1);
});

test('watch registration that synchronously stops its Run disposes exactly once', async () => {
  const { defineMedium } = await import('@anyswarm/core');
  const canRegister = Promise.withResolvers<void>();
  const stopCalls: Promise<unknown>[] = [];
  let active = 0,
    disposal = 0;
  const mail = defineMedium({
    name: 'mail',
    attached: 'mail',
    tools: [],
    grants: [{ topic: 'state', ops: ['read'] }],
    connect: () => ({
      manifest: { read: { topic: 'state', effect: 'read' as const } },
      capabilities: [],
      async invoke() {
        return { effect: 'none' as const, value: null };
      },
      async disconnect() {},
    }),
    watch() {
      active++;
      stopCalls.push(run.stop());
      return () => {
        active--;
        disposal++;
      };
    },
  });
  const run = await startSwarm(
    { profiles: { peer: peer() }, timeout: '3s' },
    {
      name: 'watch-self-stop',
      changes: [mail],
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer', use: [mail] });
        await canRegister.promise;
      },
      async onEvent() {},
    },
  );
  canRegister.resolve();
  const report = await run.result();
  await Promise.all(stopCalls);
  await drain();
  assert.equal(active, 0);
  assert.equal(disposal, 1);
  assert.equal(report.resources, 'released');
});

test('manual tick coalesces queued calls, reports callback errors and preserves cooperative finish', async () => {
  for (const mode of ['normal', 'error', 'finish'] as const) {
    const opened = Promise.withResolvers<void>(),
      releaseOpen = Promise.withResolvers<void>();
    let calls = 0;
    const run = await startSwarm(
      { profiles: { peer: peer() }, timeout: '3s' },
      {
        name: 'tick-' + mode,
        tickMs: 100000,
        async setup(s) {
          await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, event) {
          if (event.kind === 'open') {
            opened.resolve();
            await releaseOpen.promise;
          }
          if (event.kind === 'tick') {
            calls++;
            if (mode === 'error') throw Error('callback failed');
            if (mode === 'finish') await s.finish('done');
          }
        },
      },
    );
    await run.ready();
    await opened.promise;
    const a = run.tick(),
      b = run.tick();
    const assertions =
      mode === 'error'
        ? Promise.all([
            assert.rejects(a, { code: 'UNAVAILABLE' }),
            assert.rejects(b, { code: 'UNAVAILABLE' }),
          ])
        : Promise.all([a, b]);
    releaseOpen.resolve();
    await assertions;
    assert.equal(calls, 1);
    if (mode === 'normal') await run.stop();
    assert.equal(
      (await run.result()).outcome,
      mode === 'normal' ? 'cancelled' : mode === 'finish' ? 'completed' : 'failed',
    );
  }
});

test('external close rejects ticks queued behind open on stop and deadline', async () => {
  for (const mode of ['stop', 'deadline'] as const) {
    const opened = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let ticks = 0;
    const run = await startSwarm(
      { profiles: { peer: peer() }, timeout: mode === 'deadline' ? 50 : '3s' },
      {
        name: 'queued-tick-close',
        tickMs: 100000,
        async setup(s) {
          await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(_s, e) {
          if (e.kind === 'open') {
            opened.resolve();
            await release.promise;
          }
          if (e.kind === 'tick') ticks++;
        },
      },
    );
    await run.ready();
    await opened.promise;
    const tick = assert.rejects(run.tick(), { code: 'CLOSING' });
    if (mode === 'stop') await run.stop();
    await run.result();
    await tick;
    release.resolve();
    await drain();
    assert.equal(ticks, 0);
  }
});

test('a caught finish failure does not exempt an active tick from later cancellation', async () => {
  const failedFinish = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const run = await startSwarm(
    { profiles: { peer: peer() }, timeout: '3s' },
    {
      name: 'finish-error-then-stop',
      tickMs: 100000,
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(s, e) {
        if (e.kind !== 'tick') return;
        const cycle: { value?: import('@anyswarm/core/build').Json } = {};
        cycle.value = cycle;
        await assert.rejects(s.finish(cycle));
        failedFinish.resolve();
        await release.promise;
      },
    },
  );
  await run.ready();
  const tick = assert.rejects(run.tick(), { code: 'CLOSING' });
  await failedFinish.promise;
  await run.stop();
  await tick;
  release.resolve();
  await drain();
  assert.equal((await run.result()).resources, 'released');
});

test('rollback in progress keeps a reservation unavailable to duplicate input', async () => {
  for (const mode of ['before-queue', 'after-dispatch'] as const) {
    let member!: Member, swarm!: Swarm, token!: ReturnType<Swarm['delivery']>;
    let reserves = 0;
    const undoEntered = Promise.withResolvers<void>(),
      undoRelease = Promise.withResolvers<void>();
    const attemptFinished = Promise.withResolvers<void>();
    const executor = scriptExecutor(() => {});
    if (mode === 'after-dispatch') executor.dispatch = async () => 'rejected';
    const run = await startSwarm(
      { profiles: { peer: { provider: localProvider(), executor } }, timeout: '3s' },
      {
        name: 'rollback-pending-' + mode,
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, e) {
          if (e.kind !== 'open') return;
          swarm = s;
          token = s.delivery({
            id: 'mail',
            recipient: member,
            reserve() {
              reserves++;
              if (mode === 'before-queue') throw Object.assign(Error('full'), { code: 'FULL' });
            },
            async refused() {
              undoEntered.resolve();
              await undoRelease.promise;
              throw Error('uncertain');
            },
            settled() {
              throw Error('unexpected settlement');
            },
          });
          if (mode === 'before-queue')
            await assert.rejects(s.input(member, 'data', { key: 'v1', delivery: token }), {
              code: 'UNKNOWN',
            });
          else await s.input(member, 'data', { key: 'v1', delivery: token });
          attemptFinished.resolve();
        },
      },
    );
    await undoEntered.promise;
    await assert.rejects(swarm.input(member, 'data', { key: 'v1', delivery: token }), { code: 'UNKNOWN' });
    assert.equal(swarm.idle(member), false);
    assert.equal(reserves, 1);
    undoRelease.resolve();
    await attemptFinished.promise;
    await run.stop();
    const report = await run.result();
    assert.equal(report.pendingDeliveries?.length, 1);
    assert.ok(report.unresolved.includes(report.pendingDeliveries![0]));
  }
});
