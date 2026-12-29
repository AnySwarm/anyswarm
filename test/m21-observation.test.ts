import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSwarm, defineMedium, openRecord, type Member } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { setImmediate as drain } from 'node:timers/promises';

async function overflow(count: number, observe: boolean | 'removed') {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const inputs: number[] = [],
    control: string[] = [],
    stops: number[] = [];
  let member!: Member,
    reads = 0,
    busy = false;
  const medium = defineMedium({
    name: 'noise',
    operations: {
      read: { topic: 'state', effect: 'read', description: 'Fixed read', inputSchema: { type: 'object' } },
      append: { topic: 'state', effect: 'write', description: 'Seed once', inputSchema: { type: 'object' } },
    },
    run(tx, { op }) {
      if (op === 'append') tx.append('state', { value: 17 });
      return 17;
    },
  });
  const executor = scriptExecutor(async (p) => {
    const input = p.cause.kind === 'change' ? -1 : (p.cause.value as number);
    inputs.push(input);
    if (input !== 1) return;
    entered.resolve();
    await gate.promise;
    const binding = (await p.bindings()).find((b) => b.name === 'noise')!;
    await p.invoke(binding.medium, 'append', {}, { requestId: 'seed' });
    for (let i = 0; i < count; i++) {
      const result = await p.readTopic(
        { medium: binding.medium, topic: 'state' },
        { after: 'beginning', limit: 1 },
        { requestId: 'fixed-' + i },
      );
      assert.deepEqual(
        result.items.map((item) => item.data),
        [{ value: 17 }],
      );
      reads++;
    }
  });
  const stop = executor.stop;
  executor.stop = async (...args) => {
    stops.push(inputs.length);
    return stop(...args);
  };
  const run = await startSwarm(
    { profiles: { peer: { provider: localProvider(), executor } }, timeout: '30s', window: 1024 },
    {
      name: 'diagnostics-do-not-control',
      async setup(s) {
        member = await s.spawn({ name: 'critical', profile: 'peer', use: [medium], prompt: 1 });
      },
      async onEvent(s, event) {
        assert.equal(busy, false);
        busy = true;
        try {
          await drain();
          if ('agent' in event && event.kind === 'settled') {
            control.push('settled:' + inputs.length);
            if (inputs.length === 1) await s.input(member, 2);
            else await s.finish({ delivered: [1, 2], reads: count });
          }
        } finally {
          busy = false;
        }
      },
    },
  );
  await entered.promise;
  const before = await run.snapshot();
  // Open a real observer but leave it behind while the critical member emits noise.
  const abort = new AbortController();
  const iterator = observe
    ? run.watch(run.run, { after: before.cursor, signal: abort.signal })[Symbol.asyncIterator]()
    : undefined;
  let first: Promise<IteratorResult<import('@anyswarm/core/build').Fact>> | undefined;
  if (iterator) first = iterator.next();
  if (observe === 'removed') {
    abort.abort();
    await first;
    await iterator?.return?.();
  }
  gate.resolve();
  const report = await run.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.unresolved, []);
  assert.equal(reads, count);
  assert.deepEqual(inputs, [1, 2]);
  assert.deepEqual(control, ['settled:1', 'settled:2']);
  assert.deepEqual(stops, [2]);
  if (iterator && observe === true) {
    await first;
    await assert.rejects(iterator.next(), { code: 'GAP' });
    await iterator.return?.();
  }
  const record = openRecord(await run.exportRecord());
  const verdict = record.verify();
  if (count > 65536) {
    assert.equal(report.evidence, 'partial');
    assert.equal(verdict.verdict, 'inconclusive');
    assert.ok(verdict.gaps.length);
  } else assert.equal(verdict.verdict, 'consistent');
  return { result: report.result, inputs, control, stops, reads };
}

for (const count of [1025, 65537])
  test(
    'N03 serial control survives ' + count + ' structural reads with no observer or a lagging observer',
    { timeout: 45000 },
    async () => {
      const baseline = await overflow(count, false);
      assert.deepEqual(baseline, await overflow(count, true));
      if (count === 1025) assert.deepEqual(baseline, await overflow(count, 'removed'));
    },
  );

function shuffle(seed: number, size: number) {
  const values = Array.from({ length: size }, (_, i) => i);
  for (let i = size - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

test(
  'N09 seeded completion order and duplicate late callbacks preserve serial policy, limits and one closing decision',
  { timeout: 5000 },
  async () => {
    for (const seed of [1, 7, 21, 42, 73, 101]) {
      const rank = shuffle(seed, 4),
        members: Member[] = [],
        deliveries: string[] = [];
      const active = new Set<string>(),
        completed = new Set<string>();
      let maximum = 0,
        inCallback = false,
        settled = 0;
      const executor = scriptExecutor(async (p) => {
        const value = p.cause.kind === 'change' ? '' : String(p.cause.value);
        for (let delay = 0; delay < rank[Number(value.split(':')[0])]; delay++) await drain();
        assert.ok(!deliveries.includes(value));
        deliveries.push(value);
      });
      const dispatch = executor.dispatch.bind(executor);
      executor.dispatch = async (...args) => {
        const id = args[0].id;
        active.add(id);
        maximum = Math.max(maximum, active.size);
        const callback = args[5];
        args[5] = (state) => {
          active.delete(id);
          callback?.(state);
          // Same old activation replays after subsequent admission, never a new turn.
          void drain().then(() => {
            callback?.(state);
          });
        };
        return dispatch(...args);
      };
      const raceStop = seed % 2 === 0;
      const decide = Promise.withResolvers<void>();
      const run = await startSwarm(
        { profiles: { peer: { provider: localProvider(), executor } }, maxConcurrent: 2, timeout: '3s' },
        {
          name: 'random-order-' + seed,
          async setup(s) {
            for (let i = 0; i < 4; i++)
              members.push(await s.spawn({ name: 'peer-' + i, profile: 'peer', prompt: i + ':first' }));
          },
          async onEvent(s, event) {
            assert.equal(inCallback, false);
            inCallback = true;
            try {
              await drain();
              if (event.kind !== 'settled') return;
              assert.ok(!completed.has(event.turn.id));
              completed.add(event.turn.id);
              settled++;
              if (settled === 4) for (let i = 0; i < 4; i++) await s.input(members[i], i + ':second');
              if (settled === 8) {
                decide.resolve();
                await drain();
                await s.finish('all-eight');
              }
            } finally {
              inCallback = false;
            }
          },
        },
      );
      if (raceStop) void decide.promise.then(() => run.stop({ requestId: 'race-stop' }));
      const report = await run.result();
      assert.ok(['completed', 'cancelled'].includes(report.outcome));
      if (!raceStop) assert.equal(report.result, 'all-eight');
      assert.equal(deliveries.length, 8);
      assert.equal(new Set(deliveries).size, 8);
      assert.ok(maximum <= 2);
      assert.equal(report.execution, 'stopped');
      assert.equal(report.resources, 'released');
      await drain();
      await drain();
      assert.equal((await run.result()).outcome, report.outcome);
      const facts = [...openRecord(await run.exportRecord()).history()];
      assert.equal(facts.filter((f) => f.kind === 'run.closing').length, 1);
      assert.equal(facts.filter((f) => f.kind === 'run.closed').length, 1);
    }
  },
);

test('N09 a throwing serial callback closes once and fences late executor settlements', async () => {
  const run = await startSwarm(
    {
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(async () => {
            await drain();
          }),
        },
      },
      timeout: '1s',
    },
    {
      name: 'callback-failure',
      async setup(s) {
        await s.spawn({ name: 'batch', profile: 'peer', count: 4, prompt: null });
      },
      async onEvent(_s, event) {
        if (event.kind === 'settled') throw Error('domain callback failed');
      },
    },
  );
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.resources, 'released');
  await drain();
  const facts = [...openRecord(await run.exportRecord()).history()];
  assert.equal(facts.filter((f) => f.kind === 'run.closing').length, 1);
  assert.equal(facts.filter((f) => f.kind === 'run.closed').length, 1);
});

test('N09 operator stop is not starved by a blocked callback and late policy work stays fenced', async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let dispatched = 0;
  const run = await startSwarm(
    {
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(() => {
            dispatched++;
          }),
        },
      },
      timeout: '2s',
    },
    {
      name: 'blocked-callback-stop',
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(s, event) {
        if (event.kind !== 'open') return;
        entered.resolve();
        await release.promise;
        await assert.rejects(s.spawn({ name: 'too-late', profile: 'peer', prompt: null }));
      },
    },
  );
  await entered.promise;
  try {
    await run.stop({ requestId: 'operator-stop' });
    const report = await run.result();
    assert.equal(report.outcome, 'cancelled');
    assert.equal(report.resources, 'released');
  } finally {
    release.resolve();
  }
  await drain();
  await drain();
  assert.equal(dispatched, 0);
});
