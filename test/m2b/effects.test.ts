import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createHost, type Status, type Setup } from '../../src/run/index.js';
import type { AttachedMedium } from '../../src/contracts/ports.js';
import { id, limits } from './crash.js';

async function interrupted(t: TestContext, count = 1) {
  const directory = mkdtempSync(join(tmpdir(), 'external-status-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const stats = { calls: [] as string[], queries: [] as string[], opened: 0, closed: 0 };
  const host = (resolve?: AttachedMedium['resolve'], cleanupMs = 500) =>
    createHost({
      directory,
      version: 'v1',
      durable: true,
      profiles: {},
      cleanupMs,
      attached: {
        remote(): AttachedMedium {
          stats.opened++;
          return {
            manifest: { save: { effect: 'write', topic: 'items' } },
            capabilities: [],
            async invoke(action) {
              stats.calls.push(action.operationId);
              throw Error('lost reply');
            },
            resolve:
              resolve &&
              (async op => {
                stats.queries.push(op);
                return resolve(op);
              }),
            async disconnect() {
              stats.closed++;
            },
          };
        },
      },
    });
  const handle = await host().start(
    {
      name: 'external',
      async setup(s: Setup) {
        const remote = await s.mount('remote', { ownership: 'attached', adapter: 'remote', config: {} }, id('connect'));
        const done = await s.mount(
          'done',
          { ownership: 'owned', adapter: 'm1.stream', config: { topics: ['done'] } },
          id('done'),
        );
        await s.finishOn({ medium: done, topic: 'done' }, id('finish'));
        for (let n = 0; n < count; n++)
          await assert.rejects(s.invoke(remote, 'save', { n }, id('write-' + n)), { code: 'UNKNOWN' });
        await s.invoke(done, 'append', { topic: 'done', data: 'private' }, id('commit'));
      },
    },
    null,
    limits,
    id('run'),
  );
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(stats.calls.length, count);
  assert.deepEqual(report.unresolved, stats.calls);
  return { host, stats, run: handle.run };
}

const committed = (operationId: string): Status => ({
  operationId,
  state: 'confirmed',
  effect: 'committed',
  receiptRef: 'remote-receipt',
});

test('D07: trusted receipt resolves a lost reply by identity without replay or repeated queries', async t => {
  for (const applied of [true, false]) {
    const { host, stats, run } = await interrupted(t);
    const operationId = stats.calls[0];
    const reply: Status = applied
      ? committed(operationId)
      : { operationId, state: 'rejected', effect: 'not_committed', receiptRef: 'rejected' };
    const resolve = async () => reply;
    for (let n = 0; n < 2; n++) {
      const recovered = await host(resolve).recover(run, id('recover-' + n));
      assert.equal(recovered.kind, 'terminal');
      assert.deepEqual(recovered.report.unresolved, []);
      assert.equal(recovered.report.outcome, 'completed');
      const review = await host().reopenForReview(run);
      assert.deepEqual((await review.reconcile(id('review'))).unresolved, []);
      const result = await review.lookup({ operationId });
      assert.equal(result.effect, reply.effect);
      assert.equal(result.receiptRef, reply.receiptRef);
      assert.equal(result.state, reply.state);
    }
    assert.deepEqual(stats.queries, [operationId]);
    assert.equal(stats.calls.length, 1);
    assert.equal(stats.opened, stats.closed);
  }
});

test('D08: wrong, missing and late evidence never clears an effect or leaks a probe connection', async t => {
  const { host, stats, run } = await interrupted(t, 3);
  const probes = [
    (op: string) => ({ ...committed(op), operationId: 'wrong' }),
    (op: string) => ({ ...committed(op), receiptRef: '' }),
    (op: string) => ({ ...committed(op), target: run }),
    (op: string) => ({ ...committed(op), state: 'unknown' as const }),
  ];
  for (const probe of probes) {
    const result = await host(async op => probe(op)).recover(run, id('bad'));
    assert.equal(result.kind, 'terminal');
    assert.deepEqual(result.report.unresolved, stats.calls);
  }
  const before = stats.opened;
  const stalled = await host(() => new Promise<Status>(() => {}), 50).recover(run, id('timeout'));
  assert.equal(stalled.kind, 'terminal');
  assert.equal(stalled.report.resources, 'pending');
  assert.equal(stats.opened, before + 1);
  assert.equal(stats.opened, stats.closed);
  for (const op of stats.calls) assert.ok(stalled.report.unresolved.includes(op));
  const resolved = await host(async op => committed(op)).recover(run, id('good'));
  assert.equal(resolved.kind, 'terminal');
  assert.equal(resolved.report.resources, 'released');
  assert.deepEqual(resolved.report.unresolved, []);
  assert.equal(stats.calls.length, 3);
  assert.equal(stats.opened, stats.closed);
});
