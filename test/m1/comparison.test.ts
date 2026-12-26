import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import type { Agent, Snapshot, Program } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';

const limits = {
  maxMembers: 1,
  maxConcurrent: 1,
  maxActivations: 2,
  maxQueue: 1,
  maxSubscriptions: 1,
  maxRedeliveries: 1,
  deadlineMs: 5000,
  turnMs: 1000,
};
const id = (requestId: string) => ({ requestId });

// §10.3. Hold storage, grants, the executor and the failure point constant.
// A and B use explicit input only. The harness observes settlement in every arm.
for (const fault of [false, true]) {
  test('W05: compare message, manual retry and two automatic policies, failure before ack=' + fault, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'anyswarm-comparison-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    for (const policy of ['message', 'manual', 'automatic', 'observed'] as const) {
      const automatic = policy === 'automatic' || policy === 'observed';
      let reader: Agent;
      let active = 0,
        peak = 0,
        callbacks = 0,
        delivered = 0;
      const reads: string[] = [];
      const entries: string[] = [];
      const provider = localProvider();
      const executor = scriptExecutor(async port => {
        peak = Math.max(peak, ++active);
        entries.push(port.cause.kind);
        try {
          const [{ medium }] = await port.bindings();
          const wake = port.cause.kind === 'change' ? port.cause.wake : undefined;
          const page = wake
            ? await port.changes(wake, { limit: 1 })
            : await port.readTopic({ medium, topic: 'in' }, { after: 'beginning', limit: 1 }, id(port.activation.id));
          const [item] = page.items;
          reads.push(item.id);
          await port.invoke(medium, 'append', { topic: 'out', data: item.id }, id('reply-' + item.id));
          if (fault && entries.length === 1) throw Error('after output commit, before acknowledgement');
          if (wake && 'proof' in page && typeof page.proof === 'string')
            await port.ack(wake.subscription, page.proof, id('seen'));
          delivered++;
        } finally {
          active--;
        }
      });
      const host = createHost({ directory, profiles: { reader: { provider, executor } } });
      const from = Promise.withResolvers<Snapshot>();
      const program: Program<string> = {
        name: policy,
        async setup(env, input) {
          const medium = await env.mount(
            'stream',
            {
              adapter: 'm1.stream',
              ownership: 'owned',
              config: { topics: ['in', 'out'] },
            },
            id('mount'),
          );
          reader = await env.spawn({ name: 'reader', profile: 'reader' }, id('reader'));
          await env.bind(
            reader,
            medium,
            [
              { topic: 'in', ops: ['read', 'subscribe'] },
              { topic: 'out', ops: ['append'] },
            ],
            { ...id('bind'), ifVersion: 0 },
          );
          if (automatic) await env.wakeOn(reader, { source: { medium, topic: 'in' }, after: 'now' }, id('sub'));
          from.resolve(await env.snapshot());
          await env.invoke(medium, 'append', { topic: 'in', data: input }, id('seed'));
          if (!automatic) await env.activate(reader, null, id('send'));
        },
      };
      if (policy === 'manual')
        program.controller = async env => {
          callbacks++;
          for await (const fact of env.watch(env.run, { after: (await from.promise).cursor, signal: env.signal })) {
            if (fact.kind === 'activation.settled') return;
            if (fact.kind === 'activation.failed') {
              await env.activate(reader, null, id('retry'));
              return;
            }
          }
        };
      if (policy === 'observed')
        program.controller = async env => {
          callbacks++;
          await env.snapshot();
        };
      const handle = await host.start(program, 'input', limits, id(policy));
      for await (const fact of handle.watch(handle.run, { after: (await from.promise).cursor })) {
        if (fact.kind === 'activation.settled' || (policy === 'message' && fact.kind === 'activation.failed')) break;
      }
      await handle.stop(id('stop'));
      const report = await handle.result();
      const start = performance.now();
      const bytes = await handle.exportRecord();
      const exportMs = performance.now() - start;
      const record = openRecord(bytes);
      const history = [...record.history()];
      const expected = fault && policy !== 'message' ? 2 : 1;
      assert.equal(entries.length, expected);
      assert.equal(callbacks, Number(policy === 'manual' || policy === 'observed'));
      assert.equal(delivered, Number(!fault || policy !== 'message'));
      assert.equal(reads.length, expected);
      assert.equal(new Set(reads).size, 1);
      assert.equal(peak, 1);
      assert.equal(active, 0);
      assert.equal(entries.filter(kind => kind === 'change').length, automatic ? expected : 0);
      assert.equal(history.filter(f => f.kind === 'subscription.acked').length, Number(automatic));
      assert.equal(history.filter(f => f.kind === 'activation.failed').length, Number(fault));
      assert.equal(report.outcome, 'cancelled');
      assert.deepEqual(report.unresolved, []);
      assert.deepEqual(await provider.find(reader!, id('audit')), []);
      assert.deepEqual(record.verify(), { verdict: 'consistent', gaps: [] });
      const path = join(directory, handle.run.id, 'media.sqlite');
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media_changes').get()?.n, 2);
        assert.equal(
          db.prepare('SELECT COUNT(*) AS n FROM media_changes WHERE body=?').get(JSON.stringify(reads[0]))?.n,
          1,
        );
      } finally {
        db.close();
      }
      const at = (kind: string) => Date.parse(history.find(f => f.kind === kind)!.at);
      t.diagnostic(
        JSON.stringify({
          policy,
          fault,
          attempts: entries.length,
          delivered,
          peak,
          exportMs,
          commitToReadyMs: at(automatic ? 'wake.eligible' : 'activation.queued') - at('medium.committed'),
          queueMs: at('activation.dispatched') - at('activation.queued'),
          executionMs: at(fault ? 'activation.failed' : 'activation.settled') - at('activation.dispatched'),
          releaseMs: at('resource.released') - at('run.closing'),
          recordBytes: bytes.byteLength,
          sqliteBytes: statSync(path).size,
        }),
      );
    }
  });
}
