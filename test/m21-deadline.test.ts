import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as drain } from 'node:timers/promises';
import { defineMedium, startSwarm, type Member } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const operation = (effect: 'read' | 'write') => ({
  effect,
  topic: 'state',
  description: effect,
  inputSchema: { type: 'object' as const },
});

test('a continuous local tool loop cannot outrun the Run deadline, with or without yielding', async () => {
  for (const yieldEvery of [0, 8]) {
    let writes = 0;
    const board = defineMedium({
      name: 'board',
      operations: { list: operation('read'), claim: operation('write') },
      run(tx, { op }) {
        if (op === 'list') return 17;
        writes++;
        tx.put('claimed', true);
        return true;
      },
    });
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(async (port) => {
        const [{ medium }] = await port.bindings();
        const start = performance.now();
        for (let i = 1; performance.now() - start < 220; i++) {
          await port.invoke(medium, 'list', {}, { requestId: 'q-' + i });
          if (yieldEvery && i % yieldEvery === 0) await drain();
        }
        await port.invoke(medium, 'claim', {}, { requestId: 'late' });
      }),
    };
    const run = await startSwarm({ profiles: { peer }, timeout: 100, until: 'initial-turns' }, async (s) => {
      await s.spawn({ name: 'reader', profile: 'peer', prompt: null, use: [board] });
    });
    const report = await run.result();
    assert.equal(writes, 0);
    assert.equal(report.outcome, 'expired');
    assert.equal(
      report.operations?.some((op) => op.op === 'claim'),
      false,
    );
  }
});

for (const budget of ['run', 'turn', 'normal'] as const) {
  test(
    'dynamic attached write at the ' + budget + ' boundary uses Host time, independent of policy time',
    async (t) => {
      let elapsed = 0;
      t.mock.method(performance, 'now', () => elapsed);
      const writes: string[] = [];
      const endpoint = defineMedium({
        name: 'service',
        attached: 'service',
        tools: [],
        grants: [{ topic: 'state', ops: ['write'] }],
        connect: () => ({
          manifest: { write: { topic: 'state', effect: 'write' as const } },
          capabilities: [],
          async invoke(action) {
            writes.push(action.operationId);
            return { effect: 'unverified', value: null };
          },
          async disconnect() {},
        }),
      });
      const peer = {
        provider: localProvider(),
        executor: scriptExecutor(async (port) => {
          const [{ medium }] = await port.bindings();
          elapsed = budget === 'normal' ? 1 : 1000;
          // A client can handle a refusal and still report successful execution.
          try {
            await port.invoke(medium, 'write', {}, { requestId: 'write' });
          } catch {}
        }),
      };
      let writer!: Member;
      const run = await startSwarm(
        { profiles: { peer }, timeout: budget === 'turn' ? 3000 : 1000, limits: { turnMs: 1000 } },
        {
          name: 'dynamic',
          now: () => 17,
          async setup(s) {
            writer = await s.spawn({ name: 'writer', profile: 'peer', use: [endpoint] });
          },
          async onEvent(s, event) {
            if (event.kind === 'open') await s.input(writer, null);
            if (event.kind === 'settled') await s.finish('ok');
          },
        },
      );
      const report = await run.result();
      assert.equal(writes.length, budget === 'normal' ? 1 : 0);
      assert.equal(
        report.outcome,
        budget === 'normal' ? 'completed' : budget === 'turn' ? 'failed' : 'expired',
      );
      assert.deepEqual(report.unresolved, []);
      assert.equal(report.resources, 'released');
    },
  );
}

test('late settlement alone cannot complete a fixed batch', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  for (const timeout of [1000, 3000]) {
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        elapsed += 1000;
      }),
    };
    const run = await startSwarm(
      { profiles: { peer }, timeout, limits: { turnMs: 1000 }, until: 'initial-turns' },
      async (s) => {
        await s.spawn({ name: 'peer', profile: 'peer', prompt: null });
      },
    );
    assert.equal((await run.result()).outcome, timeout === 1000 ? 'expired' : 'failed');
  }
});

test('a sent write crossing expiry stays unknown and is never retried', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const ledger: string[] = [];
  const service = defineMedium({
    name: 'service',
    attached: 'service',
    tools: [],
    grants: [{ topic: 'state', ops: ['write'] }],
    connect: () => ({
      manifest: { write: { topic: 'state', effect: 'write' as const } },
      capabilities: [],
      async invoke(action) {
        ledger.push(action.operationId);
        elapsed = 1000;
        return { effect: 'unverified', value: null };
      },
      async disconnect() {},
    }),
  });
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (port) => {
      const [{ medium }] = await port.bindings();
      await port.invoke(medium, 'write', {}, { requestId: 'write' });
    }),
  };
  const run = await startSwarm({ profiles: { peer }, timeout: 1000, until: 'initial-turns' }, async (s) => {
    await s.spawn({ name: 'peer', profile: 'peer', prompt: null, use: [service] });
  });
  const before = await run.result();
  assert.equal(before.outcome, 'expired');
  assert.equal(ledger.length, 1);
  assert.deepEqual(before.unresolved, ledger);
  assert.equal((await run.lookup({ operationId: ledger[0] })).effect, 'unknown');
  const after = await run.reconcile();
  assert.deepEqual(after.unresolved, ledger);
  assert.equal(after.operations?.[0].effect, 'unknown');
  assert.equal(ledger.length, 1);
});
