import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localProvider } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';
import { endpoint, id, limits } from './fixture.js';

// Exercise actual Swarm Programs over committed pages, not a synthetic queue.
test(
  'G11: a slow broadcast consumer leaves other members and another Run eligible under load',
  { timeout: 90_000 },
  async t => {
    const readers = Number(process.env.ANYSWARM_M3_READERS ?? 4);
    const writes = Number(process.env.ANYSWARM_M3_CHANGES ?? 64);
    assert.ok(Number.isSafeInteger(readers) && readers >= 2 && readers <= 16);
    assert.ok(Number.isSafeInteger(writes) && writes >= 1 && writes <= 256);
    const pages = Math.ceil(writes / 16);
    const perRun = pages * readers;
    const peer = await endpoint(t);
    const pool = peer.pool({
      maxConcurrent: 3,
      maxConcurrentPerRun: 2,
      maxQueued: 2 * readers,
      maxQueuedPerRun: readers,
      maxOperations: 4 * perRun,
      maxUnits: 4 * perRun * 10,
      maxUnitsPerRun: perRun * 10,
      timeoutMs: 25_000,
      window: 8,
    });
    const sockets = new Set<number>();
    for (const phase of ['first', 'repeat']) {
      const start = performance.now();
      const offset = peer.calls.length;
      const seen = new Map<string, number[]>();
      const failures: unknown[] = [];
      let firstTurn: number | undefined;
      let firstResponse: number | undefined;
      const executor = pool.executor(async (port, client) => {
        try {
          firstTurn ??= performance.now();
          if (port.cause.kind !== 'change') throw Error('Unexpected turn');
          const wake = port.cause.wake;
          const page = await port.changes(wake, { limit: 16 });
          const member = seen.get(port.self.id)!;
          const key = String(page.items[0].data);
          const response = await client.request(
            'writer',
            {
              input: port.self.id,
              data: page.items.map(x => x.data),
            },
            id('page-' + key),
          );
          firstResponse ??= performance.now();
          assert.equal(response.units, 3);
          member.push(...page.items.map(x => Number(x.data)));
          await port.ack(wake.subscription, page.proof, id('ack-' + key));
          if (member.length === writes) {
            const finish = (await port.bindings()).find(x => x.name === 'completion')!;
            await port.invoke(finish.medium, 'ready', null, id('ready'));
          }
        } catch (error) {
          failures.push(error);
          throw error;
        }
      });
      const program = defineSwarm({
        name: 'broadcast',
        async setup(s) {
          const m = await s.mount(
            'source',
            { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['feed'] } },
            id('source'),
          );
          const end = await s.mount(
            'completion',
            { adapter: 'count', ownership: 'owned', config: {} },
            id('completion'),
          );
          await s.finishOn({ medium: end, topic: 'done' }, id('stop-limit'));
          for (let i = 0; i < readers; i++) {
            const a = await s.spawn({ name: 'worker-' + i, profile: 'reader' }, id('spawn-' + i));
            seen.set(a.id, []);
            await s.bind(a, m, [{ topic: 'feed', ops: ['read', 'subscribe'] }], {
              requestId: 'source-' + i,
              ifVersion: 0,
            });
            await s.bind(a, end, [{ topic: 'done', ops: ['ready'] }], { requestId: 'finish-' + i, ifVersion: 0 });
            await s.wakeOn(a, { source: { medium: m, topic: 'feed' }, after: 'now' }, id('watch-' + i));
          }
          for (let i = 0; i < writes; i++) await s.invoke(m, 'append', { topic: 'feed', data: i }, id('seed-' + i));
        },
      });
      const handles = await Promise.all(
        [1, 2].map(async () => {
          const host = createHost({
            profiles: { reader: { executor, provider: localProvider() } },
            managed: {
              count: {
                manifest: { ready: { topic: 'done', effect: 'write' } },
                run(tx, command) {
                  if (!tx.get(command.subject)) {
                    tx.put(command.subject, true);
                    const count = Number(tx.get('count') ?? 0) + 1;
                    tx.put('count', count);
                    if (count === readers) tx.append('done', count);
                  }
                  return null;
                },
              },
            },
          });
          return host.start(
            program,
            null,
            {
              ...limits,
              maxMembers: readers,
              maxConcurrent: readers,
              maxSubscriptions: readers,
              maxActivations: perRun,
              deadlineMs: 35_000,
              turnMs: 30_000,
            },
            id('run'),
          );
        }),
      );
      t.after(async () => {
        await Promise.all(handles.map(h => h.stop(id('cleanup'))));
      });
      const slow = await peer.call(offset);
      // Hold the first request until every *other* subscriber has sent its last page.
      const total = 2 * perRun;
      for (let n = 1; n <= total - pages; n++) {
        const call = await peer.call(offset + n);
        assert.notEqual(call.input, slow.input);
        call.respond();
      }
      assert.equal(seen.get(slow.input)?.length, 0);
      assert.equal(peer.outstanding.has(slow.operation), true);
      slow.respond();
      for (let n = total - pages + 1; n < total; n++) (await peer.call(offset + n)).respond();
      const reports = await Promise.all(handles.map(h => h.result()));
      assert.deepEqual(failures, []);
      for (const [i, report] of reports.entries()) {
        assert.equal(report.outcome, 'completed');
        assert.equal(report.resources, 'released');
        assert.equal((report.usage as { activations: number }).activations, perRun);
        assert.equal(openRecord(await handles[i].exportRecord()).verify().verdict, 'consistent');
      }
      const expected = Array.from({ length: writes }, (_, i) => i);
      for (const actual of seen.values()) assert.deepEqual(actual, expected);
      const counts = pool.view.snapshot();
      assert.ok(counts.runs.every(run => run.peakHeld <= 2 && run.chargedUnits === perRun * 3));
      assert.ok(peer.peak() <= 3);
      assert.equal(counts.totals.reservedUnits, 0);
      assert.equal(peer.calls.length, offset + total);
      const batch = peer.calls.slice(offset);
      const reused = batch.filter(x => sockets.has(x.socket)).length;
      for (const x of batch) sockets.add(x.socket);
      t.diagnostic(
        JSON.stringify({
          phase,
          hosts: handles.length,
          readersPerRun: readers,
          writesPerRun: writes,
          attempted: total,
          delivered: seen.size * writes,
          peakHttp: peer.peak(),
          reusedSocketCalls: reused,
          firstTurnMs: Math.round(firstTurn! - start),
          firstResponseMs: Math.round(firstResponse! - start),
          totalMs: Math.round(performance.now() - start),
          observerGap: pool.view.changes(0).omitted,
        }),
      );
    }
  },
);
