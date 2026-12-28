import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost, defineSwarm, openRecord, type Activation } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { limits, request } from '../../../examples/swarm-program/expressiveness/common.js';

for (const mode of ['rejected', 'synchronous failure', 'failed', 'settled'] as const)
  test('records executor acceptance independently of terminal outcome: ' + mode, async () => {
    const executor = scriptExecutor(() => {
      if (mode === 'failed') throw Error('private');
    });
    if (mode === 'rejected') executor.dispatch = async () => 'rejected';
    if (mode === 'synchronous failure')
      executor.dispatch = async (_a, _b, _c, _d, _e, done) => {
        done?.('failed');
        return 'accepted';
      };
    const host = createHost({ profiles: { peer: { executor, provider: localProvider() } } });
    let turn: Activation;
    let snapshot: unknown;
    const h = await host.start(
      defineSwarm<null>({
        name: 'dispatch-proof',
        async setup(s) {
          const peer = await s.spawn({ name: 'a', profile: 'peer' }, request('peer'));
          turn = await s.activate(peer, null, request('start'));
        },
        async controller(c) {
          const snap = await c.snapshot(turn);
          if (!['failed', 'settled'].includes((snap.state as { state: string }).state))
            for await (const event of c.watch(turn, { after: snap.cursor, signal: c.signal }))
              if (['activation.failed', 'activation.settled'].includes(event.kind)) break;
          snapshot = (await c.snapshot(turn)).state;
          await c.finish(null, request('finish'));
        },
      }),
      null,
      limits(1),
      request('launch'),
    );
    const report = await h.result();
    assert.equal(report.outcome, 'completed');
    const verdict = mode === 'settled' ? 'settled' : 'failed';
    const dispatch = mode === 'rejected' ? 'rejected' : 'accepted';
    assert.deepEqual(snapshot, { state: verdict, dispatch });
    const record = openRecord(await h.exportRecord());
    const events = [...record.history({})].filter((e) => e.subject?.id === turn.id);
    assert.deepEqual(
      events.map((e) => e.kind.split('.')[1]),
      ['queued', 'dispatched', ...(dispatch === 'accepted' ? ['accepted'] : []), verdict],
    );
    assert.equal((events.at(-1)!.data as { dispatch: string }).dispatch, dispatch);
    assert.equal(record.verify().verdict, 'consistent');
  });

test('one exact wait survives a lost window and separates queued and active cancellation', async () => {
  const { waitForAny, activationStatus } = await import('@anyswarm/core/build');
  const first = Promise.withResolvers<void>();
  const executor = scriptExecutor(async (_port, signal) => {
    first.resolve();
    if (!signal.aborted)
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  executor.interrupt = async () => 'stopped';
  const host = createHost({ profiles: { peer: { executor, provider: localProvider() } }, window: 1 });
  let results: unknown[] = [];
  const h = await host.start(
    defineSwarm<null>({
      name: 'controller-wait',
      async setup(s) {
        const peer = await s.spawn({ name: 'worker', profile: 'peer' }, request('peer'));
        const a = await s.activate(peer, null, request('first'));
        const b = await s.activate(peer, null, request('second'));
        results = [a, b];
      },
      async controller(c) {
        await first.promise;
        const [a, b] = results as Activation[];
        const watch = c.watch.bind(c);
        let gaps = 0;
        const slow = {
          run: c.run,
          snapshot: c.snapshot.bind(c),
          async *watch(...args: Parameters<typeof watch>) {
            await c.stop(b, request('cancel-second'));
            await c.stop(a, request('cancel-first'));
            try {
              yield* watch(...args);
            } catch (e) {
              gaps++;
              throw e;
            }
          },
        };
        const done = await waitForAny(slow, [b], { signal: c.signal });
        const status = await activationStatus(c, a);
        results = [done.state, done.activation.id === b.id, status.dispatch, gaps];
        await c.finish(null, request('done'));
      },
    }),
    null,
    { ...limits(1, 2), maxQueue: 2 },
    request('launch'),
  );
  assert.equal((await h.result()).outcome, 'completed');
  assert.deepEqual(results, ['cancelled', true, 'accepted', 1]);
});

test('a cancelled compiler turn cannot start the next generation', async () => {
  const { compilerTrial } = await import(
    '../../../examples/swarm-program/expressiveness/reference/compiler/program.js'
  );
  let starts = 0;
  const trial = compilerTrial({
    names: ['one'],
    generations: 2,
    remote: 'origin',
    onMember() {
      starts++;
    },
  });
  const ex = scriptExecutor(() => {});
  ex.dispatch = async () => 'accepted';
  ex.status = async () => 'busy';
  ex.interrupt = async () => 'stopped';
  const h = await createHost({ profiles: { peer: { provider: localProvider(), executor: ex } } }).start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 20, deadlineMs: 500 },
    request('turn-timeout'),
  );
  const r = await h.result();
  assert.equal(r.outcome, 'failed');
  assert.equal(starts, 1);
  assert.equal(r.resources, 'released');
});

test('contradictory dispatch and inline completion never certify executor acceptance', async () => {
  const { waitForAny } = await import('@anyswarm/core/build');
  const executor = scriptExecutor(() => {});
  executor.dispatch = async (_a, _b, _c, _d, _e, done) => {
    done?.('settled');
    return 'rejected';
  };
  let turn: Activation;
  const h = await createHost({ profiles: { peer: { executor, provider: localProvider() } } }).start(
    defineSwarm<null>({
      name: 'uncertain-dispatch',
      async setup(s) {
        const peer = await s.spawn({ name: 'member', profile: 'peer' }, request('peer'));
        turn = await s.activate(peer, null, request('activate'));
      },
      async controller(c) {
        const result = await waitForAny(c, [turn], { signal: c.signal });
        await c.finish(result.state, request('done'));
      },
    }),
    null,
    limits(1),
    request('start'),
  );
  assert.equal((await h.result()).result, 'unknown');
  const record = openRecord(await h.exportRecord());
  assert.equal(
    [...record.history()].some((e) => e.kind === 'activation.accepted'),
    false,
  );
});

test('Compiler reconciles a delayed observer before admitting a new generation', async () => {
  const { compilerTrial } = await import(
    '../../../examples/swarm-program/expressiveness/reference/compiler/program.js'
  );
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let starts = 0,
    gaps = 0;
  const trial = compilerTrial({
    names: ['one'],
    generations: 2,
    remote: 'origin',
    onMember() {
      starts++;
    },
  });
  const executor = scriptExecutor(async () => {
    started.resolve();
    await release.promise;
  });
  const program = defineSwarm<null>({
    ...trial.program,
    async controller(c) {
      await started.promise;
      await trial.program.controller!(
        {
          ...c,
          async *watch(target, options) {
            release.resolve();
            await new Promise((resolve) => setTimeout(resolve, 25));
            try {
              yield* c.watch(target, options);
            } catch (e) {
              if ((e as { code: string }).code === 'GAP') gaps++;
              throw e;
            }
          },
        },
        null,
      );
    },
  });
  const h = await createHost({
    window: 1,
    profiles: { peer: { provider: localProvider(), executor } },
  }).start(program, null, { ...trial.limits, turnMs: 1000, deadlineMs: 3000 }, request('slow'));
  const r = await h.result();
  assert.equal(r.outcome, 'completed');
  assert.equal(r.resources, 'released');
  assert.equal(starts, 2);
  assert.ok(gaps >= 1);
});

test('Passive Board operator observes even a failure that predates the watch', async () => {
  const { stopWhenQuiet, MemberFailure } = await import(
    '../../../examples/swarm-program/expressiveness/common.js'
  );
  const { boardProgram, passiveBoard } = await import(
    '../../../examples/swarm-program/expressiveness/board.js'
  );
  const executor = scriptExecutor(() => {
    throw Error('incomplete turn');
  });
  const h = await createHost({
    profiles: { peer: { provider: localProvider(), executor } },
    managed: { board: passiveBoard },
    window: 1,
  }).start(boardProgram(['a', 'b']).program, null, limits(2), request('quiet'));
  for (let i = 0; i < 100 && !((await h.snapshot()).state as { quiescent: boolean }).quiescent; i++)
    await new Promise((r) => setTimeout(r, 1));
  assert.equal(((await h.snapshot()).state as { failedActivations: number }).failedActivations, 2);
  await assert.rejects(stopWhenQuiet(h), MemberFailure);
  assert.equal((await h.result()).outcome, 'cancelled');
});

for (const [admission, end] of [
  ['accepted', 'settled'],
  ['accepted', 'failed'],
  ['unknown', 'settled'],
] as const)
  test('executor finishes on abort with ' + admission + ' admission: ' + end, async () => {
    const { activationStatus, waitForAny } = await import('@anyswarm/core/build');
    const executor = scriptExecutor(() => {});
    executor.dispatch = async (_turn, _peer, _cause, _port, signal, done) => {
      signal.addEventListener('abort', () => done?.(end), { once: true });
      return admission;
    };
    executor.status = async () => 'unknown';
    let turn: Activation;
    const host = createHost({ profiles: { peer: { executor, provider: localProvider() } } });
    const handle = await host.start(
      defineSwarm<null>({
        name: 'abort-receipt',
        async setup(s) {
          const peer = await s.spawn({ name: 'worker', profile: 'peer' }, request('peer'));
          turn = await s.activate(peer, null, request('activate'));
        },
        async controller(c) {
          const outcome = await waitForAny(c, [turn], { signal: c.signal });
          const current = await activationStatus(c, turn);
          await c.finish([outcome.state, current.state, current.dispatch], request('done'));
        },
      }),
      null,
      limits(1),
      request('start'),
    );
    const report = await handle.result();
    const record = openRecord(await handle.exportRecord());
    const facts = [...record.history()].filter((f) => f.subject?.id === turn.id);
    assert.deepEqual(
      facts.map((f) => f.kind.split('.')[1]),
      ['queued', 'dispatched', ...(admission === 'accepted' ? ['accepted'] : []), end],
    );
    const outcome = admission === 'accepted' ? end : 'unknown';
    assert.deepEqual(report.result, [outcome, outcome, admission]);
    assert.equal(record.verify().verdict, 'consistent');
    assert.equal(report.resources, 'released');
  });
