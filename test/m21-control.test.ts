import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startSwarm, defineMedium, type Member, type DeliveryReceipt } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

test('N04 conditional admission joins identical inputs, skips busy and rejects conflicts', async () => {
  const seen: string[] = [];
  const gate = Promise.withResolvers<void>();
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      seen.push(JSON.stringify(p.cause));
      await gate.promise;
    }),
  };
  let member!: Member;
  const run = await startSwarm(
    { profiles: { peer }, timeout: '3s', retention: 1 },
    {
      name: 'versions',
      async setup(s) {
        member = await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(s, e) {
        if (e.kind === 'open') {
          const send = (value: string, key: string) => s.input(member, value, { key, ifIdle: true });
          const [a, b] = await Promise.all([send('one', '1'), send('one', '1')]);
          assert.ok(a);
          assert.deepEqual(a, b);
          await assert.rejects(send('other', '1'), { code: 'CONFLICT' });
          assert.equal(await send('two', '2'), null);
          assert.equal(await send('three', '3'), null);
          gate.resolve();
        } else if (e.kind === 'settled') {
          if (seen.length === 1) {
            assert.deepEqual(await s.input(member, 'one', { key: '1' }), e.turn);
            assert.ok(await s.input(member, 'three', { key: '3', ifIdle: true }));
          } else await s.finish('done');
        }
      },
    },
  );
  assert.equal((await run.result()).result, 'done');
  assert.equal(seen.length, 2);
});

test('N05 reserve only on admission, never commit on refused or ambiguous delivery', async () => {
  for (const mode of ['refused', 'failed', 'settled', 'commit-error', 'unknown']) {
    let member!: Member;
    const log: string[] = [];
    const executor = scriptExecutor(() => {
      if (mode === 'failed') throw Error('lost response');
    });
    if (mode === 'refused') executor.dispatch = async () => 'rejected';
    if (mode === 'unknown') executor.dispatch = async () => 'unknown';
    const run = await startSwarm(
      { profiles: { peer: { provider: localProvider(), executor } }, timeout: '3s' },
      {
        name: 'delivery',
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
          const delivery: DeliveryReceipt = {
            id: 'mail-1',
            recipient: member,
            reserve(turn, value) {
              assert.equal(value, 'one');
              log.push('reserved');
            },
            refused() {
              log.push('refused');
            },
            settled() {
              if (mode === 'commit-error') throw Error('storage');
              log.push('committed');
            },
          };
          await s.input(member, 'one', { delivery: s.delivery(delivery) });
        },
        async onEvent(s, e) {
          if (e.kind === 'settled') await s.finish('ok');
        },
      },
    );
    const r = await run.result();
    assert.equal(r.outcome, mode === 'settled' ? 'completed' : 'failed', mode);
    assert.deepEqual(
      log,
      mode === 'settled'
        ? ['reserved', 'committed']
        : mode === 'refused'
          ? ['reserved', 'refused']
          : ['reserved'],
      mode,
    );
    assert.equal(
      (r.pendingDeliveries?.length ?? 0) > 0,
      ['failed', 'commit-error', 'unknown'].includes(mode),
      mode,
    );
  }
});

test('a manual tick shares the policy clock and cannot reenter a callback', async () => {
  let time = 10;
  const events: string[] = [];
  const peer = { provider: localProvider(), executor: scriptExecutor(() => {}) };
  const run = await startSwarm(
    { profiles: { peer }, timeout: '3s' },
    {
      name: 'clock',
      now: () => time,
      tickMs: 60000,
      async setup() {},
      async onEvent(s, e) {
        events.push(e.kind + e.at);
        if (e.kind === 'tick') await s.finish('end');
      },
    },
  );
  await run.ready();
  time = 20;
  await run.tick();
  assert.equal((await run.result()).result, 'end');
  assert.deepEqual(events, ['open10', 'tick20']);
});

test('N07 a committed append signals only the selected source, a state-only write is silent', async () => {
  const board = defineMedium({
    name: 'board',
    operations: {
      post: { topic: 'state', effect: 'write', description: 'post', inputSchema: { type: 'object' } },
    },
    run(tx, { input }) {
      tx.put('value', input);
      if ((input as { text: string }).text === 'announce') tx.append('state', input);
      return null;
    },
  });
  const events: string[] = [];
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      for (const text of ['quiet', 'announce']) await p.invoke(medium, 'post', { text }, { requestId: text });
    }),
  };
  const run = await startSwarm(
    { profiles: { peer }, timeout: '3s' },
    {
      name: 'watch',
      changes: [board],
      async setup(s) {
        await s.spawn({ name: 'peer', profile: 'peer', use: [board], prompt: null });
      },
      async onEvent(s, e) {
        if (e.kind === 'changed') events.push(e.source);
        if (e.kind === 'settled') await s.finish('done');
      },
    },
  );
  assert.equal((await run.result()).outcome, 'completed');
  assert.deepEqual(events, ['board']);
});

test('required session receipt is checked in plan and bound to the exact dispatch', async () => {
  const { planSwarm } = await import('@anyswarm/core');
  const spec = {
    name: 'receipt',
    until: 'initial-turns' as const,
    async setup(s: import('@anyswarm/core').Assembly) {
      await s.spawn({ name: 'one', profile: 'peer', prompt: null });
    },
  };
  const executor = scriptExecutor(() => {});
  const opts = {
    profiles: { peer: { executor, provider: localProvider(), requireReceipt: 'session' as const } },
    timeout: '3s' as const,
  };
  assert.equal((await planSwarm(opts, spec)).ok, false);
  const dispatch = executor.dispatch.bind(executor);
  for (const sent of [true, false]) {
    const peer = {
      ...opts.profiles.peer,
      executor: {
        ...executor,
        inputReceipt: 'session' as const,
        dispatch(...args: Parameters<typeof dispatch>) {
          if (sent) args[6]?.(args[0]);
          return dispatch(...args);
        },
      },
    };
    const run = await startSwarm({ ...opts, profiles: { peer } }, spec);
    const r = await run.result();
    assert.equal(r.outcome, sent ? 'completed' : 'failed');
    assert.equal(r.receipts?.[0].received, sent);
  }
});

test('N04 and N05 identical keyed delivery joins in flight and after confirmation without reusing the token for new work', async () => {
  const peer = { provider: localProvider(), executor: scriptExecutor(() => {}) };
  let member!: Member;
  let token!: import('@anyswarm/core').Delivery;
  const effects: string[] = [];
  const run = await startSwarm(
    { profiles: { peer }, timeout: '3s' },
    {
      name: 'mail-join',
      async setup(s) {
        member = await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(s, e) {
        const send = (key: string, text: string) =>
          s.input(member, text, { key, delivery: token, ifIdle: true });
        if (e.kind === 'open') {
          token = s.delivery({
            id: 'prefix',
            recipient: member,
            reserve() {
              effects.push('reserve');
            },
            refused() {
              assert.fail('unexpected refusal');
            },
            settled() {
              effects.push('commit');
            },
          });
          const [a, b] = await Promise.all([send('v1', 'same'), send('v1', 'same')]);
          assert.ok(a);
          assert.deepEqual(a, b);
          await assert.rejects(send('v1', 'changed'), { code: 'CONFLICT' });
          await assert.rejects(send('v2', 'same'), { code: 'CONFLICT' });
        } else if (e.kind === 'settled') {
          assert.deepEqual(await send('v1', 'same'), e.turn);
          await assert.rejects(send('v2', 'same'), { code: 'CONFLICT' });
          await s.finish(effects);
        }
      },
    },
  );
  assert.deepEqual((await run.result()).result, ['reserve', 'commit']);
});
