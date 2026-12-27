// A local scheduler microbenchmark. No database, model or external execution.
// Use the same script and node binary with each compiled revision.
import { Scheduler } from '../src/core/activations/index.js';
import type { Cursor, RunRef, Topic } from '../src/contracts/sdk.js';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const run: RunRef = { kind: 'run', run: 'local', id: 'local', generation: 1 };
const source = (i: number): Topic => ({
  medium: { ...run, kind: 'medium', id: 'board' }, topic: 'task-' + i,
});
const empty = '0' as Cursor;
const unexpected = () => assert.fail('dispatch in closed setup');
for (const readers of [32, 1024]) {
  for (const broadcast of [false, true]) {
    let checks = 0;
    const scheduler = new Scheduler({
      run, current: () => true, version: () => 1, emit() {},
      executor: unexpected, port: unexpected, expired: unexpected, page: unexpected,
      limits: { maxMembers: readers, maxSubscriptions: readers, maxConcurrent: 1, maxQueue: 1,
        maxActivations: 1, maxRedeliveries: 0, turnMs: 1000, deadlineMs: 10000 },
      position() { checks++; return { after: empty, through: empty }; },
    });
    for (let i = 0; i < readers; i++) scheduler.wakeOn(
      { ...run, kind: 'agent', id: 'a-' + i },
      { source: source(broadcast ? 0 : i), after: 'now' },
    );
    const topic = source(0);
    const count = 10000;
    const samples: number[] = [];
    for (let trial = 0; trial < 6; trial++) {
      checks = 0;
      const start = performance.now();
      for (let i = 0; i < count; i++) scheduler.notify(topic);
      const ms = performance.now() - start;
      assert.equal(checks, count * (broadcast ? readers : 1));
      if (trial) samples.push(Math.round(ms * 100) / 100);
    }
    console.log(JSON.stringify({ readers, broadcast, count, checks, samples, medianMs: [...samples].sort((a,b)=>a-b)[2] }));
    scheduler.close();
  }
}
