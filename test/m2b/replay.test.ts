import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { localProvider, scriptExecutor, type AttachedMedium } from '../../src/adapters/index.js';
import { createHost, type AgentPort, type RunRef, type Status } from '../../src/run/index.js';
import { id, limits } from './crash.js';

const keys = ['accepted-cached', 'rejected-cached', 'accepted-lost', 'rejected-lost'];

function endpoint(dir: string): AttachedMedium {
  return {
    manifest: { post: { effect: 'write', topic: 'posts' } },
    capabilities: [],
    async invoke({ operationId, input }) {
      const key = String(input);
      appendFileSync(join(dir, 'writes'), JSON.stringify({ operationId, key }) + '\n');
      if (key.endsWith('-lost')) throw Error('response lost');
      return { value: 'reply-' + key, effect: 'unverified' };
    },
    async resolve(operationId) {
      const key = writes(dir).get(operationId)!;
      const receiptRef = 'receipt-' + key;
      return key.startsWith('accepted-')
        ? { operationId, receiptRef, state: 'confirmed', effect: 'committed' }
        : { operationId, receiptRef, state: 'rejected', effect: 'not_committed' };
    },
    async disconnect() {},
  };
}

function writes(dir: string) {
  const rows = readFileSync(join(dir, 'writes'), 'utf8').trim().split('\n');
  return new Map<string, string>(
    rows.map(row => {
      const { operationId, key } = JSON.parse(row);
      return [operationId, key];
    }),
  );
}

function host(dir: string, run: (port: AgentPort) => Promise<void>) {
  return createHost({
    directory: dir,
    durable: true,
    version: 'v1',
    profiles: { worker: { provider: localProvider(), executor: scriptExecutor(run) } },
    attached: { outside: () => endpoint(dir) },
  });
}

if (process.argv[2] === '--crash-after-replies') {
  const dir = process.argv[3];
  const handle = await host(dir, async port => {
    const out = (await port.bindings()).find(b => b.name === 'out')!;
    for (const key of keys) {
      const call = port.invoke(out.medium, 'post', key, id(key));
      if (key.endsWith('-lost')) await assert.rejects(call, { code: 'UNKNOWN' });
      else assert.equal((await call).value, 'reply-' + key);
    }
    process.kill(process.pid, 'SIGKILL');
  }).start(
    {
      name: 'replay',
      async setup(s) {
        const x = await s.mount('out', { adapter: 'outside', ownership: 'attached', config: {} }, id('x'));
        const y = await s.mount(
          'in',
          { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['done'] } },
          id('y'),
        );
        const a = await s.spawn({ name: 'worker', profile: 'worker' }, id('spawn'));
        await s.bind(a, x, [{ topic: 'posts', ops: ['post'] }], { requestId: 'post', ifVersion: 0 });
        await s.bind(a, y, [{ topic: 'done', ops: ['append'] }], { requestId: 'append', ifVersion: 0 });
        await s.finishOn({ medium: y, topic: 'done' }, id('finish'));
        await s.activate(a, null, id('start'));
      },
    },
    null,
    limits,
    id('run'),
  );
  writeFileSync(join(dir, 'run'), JSON.stringify(handle.run));
  await handle.result();
  process.exitCode = 2;
} else {
  test('D13: replay preserves authoritative attached receipts, even with a stale or missing response', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'recover-receipts-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--crash-after-replies', dir], {
      timeout: 15_000,
      encoding: 'utf8',
    });
    assert.equal(child.error, undefined);
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const run: RunRef = JSON.parse(readFileSync(join(dir, 'run'), 'utf8'));
    const initial = readFileSync(join(dir, 'writes'), 'utf8');
    const original = writes(dir);
    assert.deepEqual([...original.values()], keys);
    const replies: unknown[] = [];
    const receipts: Status[] = [];
    const recovery = await host(dir, async port => {
      const bindings = await port.bindings();
      const x = bindings.find(b => b.name === 'out')!;
      const y = bindings.find(b => b.name === 'in')!;
      for (const key of keys) {
        const before = await port.lookup(id(key));
        try {
          const reply = await port.invoke(x.medium, 'post', key, id(key));
          replies.push([reply.operationId, reply.value]);
        } catch {
          replies.push('refused');
        }
        receipts.push(before, await port.lookup(id(key)), await port.lookup({ operationId: before.operationId }));
      }
      await port.invoke(y.medium, 'append', { topic: 'done', data: 1 }, id('complete'));
    }).recover(run, id('recover'));
    assert.equal(recovery.kind, 'resumed');
    const report = await recovery.handle.result();
    assert.equal(report.outcome, 'completed');
    assert.equal(readFileSync(join(dir, 'writes'), 'utf8'), initial, 'no replay may call the external endpoint');
    assert.deepEqual(replies, [[[...original.keys()][0], 'reply-accepted-cached'], 'refused', 'refused', 'refused']);
    assert.equal(receipts.length, keys.length * 3);
    for (const [operationId, key] of original) {
      for (const status of receipts.splice(0, 3)) {
        assert.equal(status.operationId, operationId);
        assert.equal(status.state, key.startsWith('accepted-') ? 'confirmed' : 'rejected');
        assert.equal(status.effect, key.startsWith('accepted-') ? 'committed' : 'not_committed');
        assert.equal(status.receiptRef, 'receipt-' + key);
      }
    }
    assert.deepEqual(report.unresolved, []);
  });
}
