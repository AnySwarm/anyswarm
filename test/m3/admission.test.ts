import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelClient, Resolution } from '../../src/gateway/index.js';
import { endpoint, id, member, until } from './fixture.js';

test('G01: only deployment aliases select the route, bounded body, authorization and stream policy', async t => {
  const peer = await endpoint(t);
  const gateway = peer.pool({ maxBytes: 128 });
  const a = await member(
    t,
    gateway,
    'role',
    async (_, model) => {
      for (const key of ['stream', 'model', 'background']) {
        await assert.rejects(model.request('writer', { [key]: true }, id(key)), { code: 'INVALID' });
      }
      await assert.rejects(model.request('__proto__', {}, id('hidden')), { code: 'DENIED' });
      await assert.rejects(model.request('reviewer', {}, id('wrong-role')), { code: 'DENIED' });
      await assert.rejects(model.request('writer', { input: 'x'.repeat(129) }, id('long')), { code: 'INVALID' });
      await assert.rejects(model.request('writer', { n: NaN }, id('nan')), { code: 'INVALID' });
      const r = await model.request('writer', { input: 'ok' }, id('send'));
      assert.equal(r.units, 3);
      assert.equal(r.operationId, peer.calls[0].operation);
    },
    ['writer'],
  );
  const call = await peer.call(0);
  assert.equal(call.token, 'Bearer PRIVATE_TOKEN');
  assert.equal(call.stream, false);
  assert.equal(call.input, 'ok');
  assert.equal(call.model, 'model-A');
  call.respond();
  await a.done;
  assert.equal(peer.calls.length, 1);
  assert.equal(gateway.view.snapshot().refused, 7);
  assert.throws(() => peer.pool({ maxUnits: 0 }));
  assert.throws(() => peer.pool({}, { url: 'http://model.invalid/example' }), /Invalid model route/);
});

test('G02: a shared pool alternates three Hosts, preserves FIFO and attributes actual HTTP attempts', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool();
  const hosts = [];
  for (const name of ['A', 'B', 'C']) {
    const a = await member(t, pool, name, async (_, model) => {
      await Promise.all(
        Array.from({ length: 3 }, (_, n) =>
          model.request(n % 2 ? 'writer' : 'reviewer', { input: name + n }, id('task-' + n)),
        ),
      );
    });
    hosts.push(a);
    await until(() => pool.view.snapshot().operations === hosts.length * 3, 'enqueued hosts');
  }
  const expected = ['A0', 'B0', 'C0', 'A1', 'B1', 'C1', 'A2', 'B2', 'C2'];
  for (const [n, input] of expected.entries()) {
    const call = await peer.call(n);
    assert.equal(call.input, input);
    assert.equal(call.model, n < 3 || n >= 6 ? 'model-B' : 'model-A');
    assert.equal(pool.view.lookup(call.operation)?.runId, hosts[n % 3].handle.run.id);
    call.respond();
  }
  await Promise.all(hosts.map(h => h.done));
  assert.equal(peer.peak(), 1);
  assert.equal(new Set(peer.calls.map(c => c.operation)).size, 9);
  const result = pool.view.snapshot();
  assert.equal(result.totals.chargedUnits, 27);
  assert.equal(result.totals.reservedUnits, 0);
  assert.deepEqual(
    result.runs.map(x => x.chargedUnits),
    [9, 9, 9],
  );
});

test('G03: per-Run and global slots and queue bounds reject before any network contact', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ maxQueued: 2, maxQueuedPerRun: 1, maxConcurrent: 2 });
  const submit = (name: string) =>
    member(t, pool, name, async (_, client) => {
      const one = client.request('writer', { input: name }, id('one'));
      const two = client.request('reviewer', { input: name }, id('two'));
      await assert.rejects(client.request('writer', {}, id('full')), { code: 'FULL' });
      await Promise.all([one, two]);
    });
  const a = await submit('A');
  await peer.call(0);
  assert.equal(peer.calls.length, 1);
  const b = await submit('B');
  await peer.call(1);
  const c = await member(t, pool, 'C', (_, client) =>
    assert.rejects(client.request('writer', {}, id('one')), { code: 'FULL' }),
  );
  await c.done;
  assert.equal(pool.view.snapshot().totals.queued, 2);
  assert.equal(pool.view.snapshot().totals.running, 2);
  assert.equal(pool.view.snapshot().refused, 3);
  for (const i of [0, 2, 1, 3]) (await peer.call(i)).respond();
  await Promise.all([a.done, b.done]);
  assert.equal(peer.peak(), 2);
  assert.deepEqual(
    peer.calls.map(c => c.input),
    ['A', 'B', 'A', 'B'],
  );
  assert.deepEqual(
    pool.view.snapshot().runs.map(r => r.peakHeld),
    [1, 1],
  );
});

test('G04: concurrent duplicates join, mutations conflict, old scopes and terminal replay never resend', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ maxOperations: 1 });
  let escaped!: ModelClient;
  const a = await member(t, pool, 'dedup', async (_, client) => {
    escaped = client;
    const first = client.request('writer', { input: 'x', n: 3 }, id('1'));
    const again = client.request('writer', { n: 3, input: 'x' }, id('1'));
    await assert.rejects(client.request('reviewer', { input: 'x', n: 3 }, id('1')), { code: 'CONFLICT' });
    const [x, y] = await Promise.all([first, again]);
    assert.deepEqual(x, y);
    assert.notEqual(x.value, y.value);
    await assert.rejects(client.request('writer', { input: 'x', n: 3 }, id('1')), {
      code: 'RECORDED',
      operationId: x.operationId,
    });
    await assert.rejects(client.request('writer', { input: 'x' }, id('2')), { code: 'FULL' });
  });
  (await peer.call(0)).respond();
  await a.done;
  await assert.rejects(escaped.request('writer', {}, id('3')), { code: 'CLOSED' });
  assert.equal(peer.calls.length, 1);
  assert.equal(pool.view.snapshot().totals.chargedUnits, 3);
});

test('G05: reserve across aliases and pools of runs before egress, then refund only metered headroom', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ maxUnits: 19, maxUnitsPerRun: 11, maxConcurrent: 3, maxConcurrentPerRun: 2 });
  const a = await member(t, pool, 'A', async (_, client) => {
    const active = client.request('writer', { input: 'first' }, id('1'));
    await assert.rejects(client.request('reviewer', {}, id('2')), { code: 'BUDGET' });
    await active;
    await assert.rejects(client.request('writer', {}, id('3')), { code: 'BUDGET' });
  });
  const first = await peer.call(0);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 10);
  const b = await member(t, pool, 'B', (_, client) =>
    assert.rejects(client.request('writer', {}, id('1')), { code: 'BUDGET' }),
  );
  await b.done;
  first.respond();
  await a.done;
  const c = await member(t, pool, 'C', (_, client) => client.request('reviewer', { input: 'third' }, id('1')));
  (await peer.call(1)).respond();
  await c.done;
  assert.equal(peer.calls.length, 2);
  assert.equal(pool.view.snapshot().totals.chargedUnits, 6);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 0);
});

test('G06: missing usage holds the reservation and an underestimated charge stops new work', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool(
    { maxUnits: 10, maxUnitsPerRun: 10 },
    {
      resolve: async operationId => ({ operationId, state: 'finished', units: 0 }),
    },
  );
  const first = await member(t, pool, 'A', (_, c) => c.request('writer', {}, id('1')));
  const op = await peer.call(0);
  op.respond({ usage: { total_tokens: -1 } });
  await first.done;
  const unmetered = pool.view.snapshot().totals;
  assert.equal(unmetered.running, 0);
  assert.equal(unmetered.unmetered, 1);
  assert.equal(unmetered.reservedUnits, 10);
  assert.equal(pool.view.lookup(op.operation)?.units, null);
  const denied = await member(t, pool, 'B', (_, c) =>
    assert.rejects(c.request('writer', {}, id('1')), { code: 'BUDGET' }),
  );
  await denied.done;
  assert.equal((await pool.reconcile(op.operation)).units, 0);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 0);
  const next = await member(t, pool, 'C', (_, c) => c.request('writer', {}, id('1')));
  (await peer.call(1)).respond({ usage: { total_tokens: 12 } });
  await next.done;
  assert.equal(pool.view.snapshot().breached, true);
  assert.equal(pool.view.snapshot().totals.chargedUnits, 12);
  const refused = await member(t, pool, 'D', (_, c) =>
    assert.rejects(c.request('writer', {}, id('1')), { code: 'BUDGET' }),
  );
  await refused.done;
  assert.equal(peer.calls.length, 2);
});

test('G07: a broken socket holds the slot until an independent, matching terminal receipt', async t => {
  const peer = await endpoint(t);
  let checks = 0;
  const pool = peer.pool(
    {},
    {
      resolve: async (operationId): Promise<Resolution> => {
        checks++;
        if (checks === 1) return { operationId: 'other', state: 'notStarted' };
        if (peer.outstanding.has(operationId)) return { operationId, state: 'unknown' };
        return { operationId, state: 'finished', units: 4 };
      },
    },
  );
  const a = await member(t, pool, 'A', (_, c) => assert.rejects(c.request('writer', {}, id('1')), { code: 'UNKNOWN' }));
  const first = await peer.call(0);
  first.loseReply();
  await a.done;
  assert.equal(pool.view.snapshot().totals.unknown, 1);
  const b = await member(t, pool, 'B', (_, c) => c.request('writer', {}, id('1')));
  await until(() => pool.view.snapshot().totals.queued === 1, 'second call queued');
  assert.equal((await pool.reconcile(first.operation)).state, 'unknown');
  assert.equal((await pool.reconcile(first.operation)).state, 'unknown');
  assert.equal(peer.calls.length, 1);
  first.respond();
  await Promise.all(Array.from({ length: 8 }, () => pool.reconcile(first.operation)));
  assert.equal(checks, 3);
  (await peer.call(1)).respond();
  await b.done;
  assert.equal(peer.peak(), 1);
  assert.equal(pool.view.snapshot().totals.chargedUnits, 7);
  assert.equal(pool.view.snapshot().totals.unknown, 0);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 0);
});

test('G08: timeouts before and after send have separate accounting and never replay', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ timeoutMs: 350 });
  const a = await member(t, pool, 'deadline', async (_, c) => {
    await Promise.all([
      assert.rejects(c.request('writer', {}, id('1')), { code: 'UNKNOWN' }),
      assert.rejects(c.request('reviewer', {}, id('2')), { code: 'EXPIRED' }),
    ]);
  });
  const first = await peer.call(0);
  await a.done;
  const { totals } = pool.view.snapshot();
  assert.equal(totals.unknown, 1);
  assert.equal(totals.reservedUnits, 10);
  assert.equal(totals.queued, 0);
  assert.equal((await pool.reconcile(first.operation)).state, 'unknown');
  assert.equal(peer.calls.length, 1);
  first.respond();
});

test('G09: cancellation and operator stop bypass a saturated data queue', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ maxQueued: 2, maxQueuedPerRun: 2 });
  const active = await member(t, pool, 'active', (_, c) =>
    assert.rejects(c.request('writer', {}, id('1')), { code: 'UNKNOWN' }),
  );
  const first = await peer.call(0);
  const queued = await member(t, pool, 'queued', (_, c) =>
    Promise.all([1, 2].map(i => assert.rejects(c.request('writer', {}, id(String(i))), { code: 'CANCELLED' }))),
  );
  await until(() => pool.view.snapshot().totals.queued === 2, 'full queue');
  const begun = performance.now();
  const stop = await queued.handle.stop(id('stop'));
  await queued.done;
  assert.equal(stop.execution, 'stopped');
  assert.equal(pool.view.snapshot().totals.queued, 0);
  assert.equal(peer.outstanding.has(first.operation), true);
  await active.handle.stop(id('stop'));
  await active.done;
  t.diagnostic('Both control paths completed after ' + (performance.now() - begun).toFixed(1) + ' ms');
  assert.equal(peer.calls.length, 1);
  assert.equal(pool.view.snapshot().totals.unknown, 1);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 10);
  assert.equal(peer.outstanding.has(first.operation), true);
  first.respond();
});

test('G10: slow observers see explicit gaps and cannot change the ledger or recover private content', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool({ window: 3 });
  const a = await member(t, pool, 'observer', async (_, c) => {
    await c.request('writer', { input: 'PRIVATE_INPUT' }, id('PRIVATE_ID'));
    await c.request('writer', {}, id('second'));
  });
  const op = await peer.call(0);
  op.respond();
  (await peer.call(1)).respond();
  await a.done;
  const page = pool.view.changes(0);
  assert.equal(page.omitted, 3);
  assert.equal(page.events.length, 3);
  assert.equal(page.cursor, 6);
  assert.doesNotMatch(JSON.stringify([page, pool.view.snapshot(), pool.view.lookup(op.operation)]), /PRIVATE_/);
  assert.throws(() => pool.view.changes(7), { code: 'INVALID' });
  const copy = pool.view.lookup(op.operation)!;
  copy.units = 37;
  assert.equal(pool.view.lookup(op.operation)?.units, 3);
  assert.equal('cancel' in pool.view, false);
  assert.equal(pool.view.changes(page.cursor).events.length, 0);
});

test('G12: the operator can cancel held requests and close a pool without draining the data queue', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool();
  const a = await member(t, pool, 'drain', async (_, c) => {
    await Promise.all([
      assert.rejects(c.request('writer', {}, id('1')), { code: 'UNKNOWN' }),
      assert.rejects(c.request('writer', {}, id('2')), { code: 'CANCELLED' }),
    ]);
    await assert.rejects(c.request('writer', {}, id('3')), { code: 'CLOSED' });
  });
  const first = await peer.call(0);
  assert.equal(pool.cancel(first.operation), true);
  assert.equal(pool.cancel(first.operation), false);
  pool.close();
  pool.close();
  await a.done;
  assert.equal(peer.calls.length, 1);
  assert.equal(pool.view.snapshot().totals.queued, 0);
  assert.equal(pool.view.snapshot().totals.unknown, 1);
  first.respond();
});

test('G13: an oversized reply or nonterminal HTTP response cannot prove remote completion', async t => {
  const peer = await endpoint(t);
  for (const [i, body] of [
    { value: 'x'.repeat(200) },
    { status: 'in_progress' },
    { error: 'PRIVATE_ERROR' },
  ].entries()) {
    const pool = peer.pool({ maxBytes: 128 });
    const a = await member(t, pool, 'uncertain', (_, c) =>
      assert.rejects(c.request('writer', {}, id('one')), { code: 'UNKNOWN' }),
    );
    const first = await peer.call(i);
    first.respond(body);
    await a.done;
    assert.equal(pool.view.snapshot().totals.unknown, 1);
    assert.equal(pool.view.snapshot().totals.reservedUnits, 10);
    assert.doesNotMatch(JSON.stringify(pool.view.changes(0)), /PRIVATE_ERROR/);
  }
});

test('G15: application abort listeners cannot keep a queued or running model scope alive', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool();
  const a = await member(t, pool, 'A', (_, c) => c.request('writer', { input: 'A' }, id('a')));
  const held = await peer.call(0);
  const b = await member(t, pool, 'B', (_, c, signal) => {
    signal.addEventListener('abort', event => event.stopImmediatePropagation());
    void c.request('writer', { input: 'B' }, id('b')).catch(() => {});
  });
  await b.done;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(pool.view.snapshot().totals.queued, 0);
  held.respond();
  await a.done;
  const c = await member(t, pool, 'C', async (_, model, signal) => {
    signal.addEventListener('abort', event => event.stopImmediatePropagation());
    await assert.rejects(model.request('writer', { input: 'C' }, id('c')), { code: 'UNKNOWN' });
  });
  const next = await peer.call(1);
  assert.equal(next.input, 'C');
  await c.handle.stop(id('stop'));
  assert.equal(pool.view.snapshot().totals.unknown, 1);
  assert.equal(pool.view.snapshot().totals.running, 0);
  assert.deepEqual(
    peer.calls.map(x => x.input),
    ['A', 'C'],
  );
  next.respond();
  await c.done;
});

test('G16: a delayed resolver cannot unlock a permit after the monotonic deadline', async t => {
  const peer = await endpoint(t);
  const pool = peer.pool(
    { timeoutMs: 250 },
    {
      resolve: async operationId => {
        // The timer callback cannot run during the provider's synchronous work.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
        return { operationId, state: 'notStarted' };
      },
    },
  );
  const a = await member(t, pool, 'A', (_, c) => assert.rejects(c.request('writer', {}, id('1')), { code: 'UNKNOWN' }));
  const held = await peer.call(0);
  held.loseReply();
  await a.done;
  assert.equal((await pool.reconcile(held.operation)).state, 'unknown');
  assert.equal(pool.view.snapshot().totals.unknown, 1);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 10);
  held.respond();
});

test('G17: class-backed routes retain deployment policy and validated reservations', async t => {
  const peer = await endpoint(t);
  let reads = 0;
  class Config {
    get url() {
      return peer.url;
    }
    readonly model = 'model-A';
    get reserveUnits() {
      reads++;
      return 5;
    }
    readonly units = 5;
    async resolve(operationId: string): Promise<Resolution> {
      return { operationId, state: 'finished', units: this.units };
    }
  }
  const pool = peer.pool({ maxUnits: 5, maxUnitsPerRun: 5, routes: { writer: new Config() } });
  const a = await member(t, pool, 'A', (_, c) => c.request('writer', {}, id('1')));
  const first = await peer.call(0);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 5);
  assert.equal(first.model, 'model-A');
  first.respond({ status: 'completed' });
  await a.done;
  assert.equal((await pool.reconcile(first.operation)).units, 5);
  const b = await member(t, pool, 'B', (_, c) => assert.rejects(c.request('writer', {}, id('1')), { code: 'BUDGET' }));
  await b.done;
  assert.equal(reads, 1);
  assert.equal(peer.calls.length, 1);
  assert.equal(pool.view.snapshot().totals.chargedUnits, 5);
  assert.equal(pool.view.snapshot().totals.reservedUnits, 0);
});
