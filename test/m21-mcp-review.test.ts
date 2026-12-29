import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { defineMedium, mcp, startSwarm } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

async function service(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'judge-review-'));
  const child = spawn('python3', [join(process.cwd(), 'benchmarks/m21/judge.py'), root], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  });
  const [port] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const ledger = async () =>
    (await readFile(join(root, 'ledger'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { root, url: 'http://127.0.0.1:' + String(port).trim() + '/mcp', ledger };
}

test('MCP retries connection initialization only for the next independent call', async (t) => {
  const { root, url, ledger } = await service(t);
  await writeFile(join(root, 'ready'), '');
  await writeFile(join(root, 'observe-initialize'), '');
  await writeFile(join(root, 'fail-initialize'), '2');
  const judge = await mcp(url, { check: 'read' }, { timeoutMs: 1000 });
  const effects: string[] = [];
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      try {
        await p.invoke(medium, 'check', { text: p.self.id }, { requestId: 'check' });
        effects.push('ok');
      } catch {
        effects.push('unknown');
      }
    }),
  };
  const h = await startSwarm(
    { profiles: { peer }, timeout: 6000, until: 'initial-turns', limits: { maxConcurrent: 1 } },
    async (s) => {
      await s.spawn({ name: 'reader', count: 3, profile: 'peer', prompt: null, use: [judge] });
    },
  );
  const r = await h.result();
  assert.equal(r.resources, 'released');
  assert.deepEqual(effects, ['unknown', 'ok', 'ok']);
  const rows = await ledger();
  assert.equal(rows.filter((x) => x.name === 'initialize').length, 3);
  assert.equal(rows.filter((x) => x.name === 'check').length, 2);
});

async function writeTrial(t: TestContext, count = 1, cleanupMs = 100) {
  const server = await service(t);
  await writeFile(join(server.root, 'reply'), '');
  const judge = await mcp(server.url, { submit: 'write' }, { status: 'status', timeoutMs: 2000 });
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      for (let i = 0; i < count; i++)
        await p.invoke(medium, 'submit', { text: 'v1' }, { requestId: 'write-' + i });
    }),
  };
  const h = await startSwarm(
    { profiles: { peer }, cleanupMs, timeout: 5000, until: 'initial-turns' },
    async (s) => {
      await s.spawn({ name: 'writer', count: 2, profile: 'peer', prompt: null, use: [judge] });
    },
  );
  const report = await h.result();
  assert.equal(report.unresolved.length, count * 2);
  return { ...server, h, report };
}

test('MCP status receipts must match every supplied trusted target field', async (t) => {
  const { root, ledger, h, report } = await writeTrial(t);
  const target = report.inventory!.media[0].medium;
  for (const change of [
    { run: 'another_run' },
    { id: 'another_medium' },
    { generation: 99 },
    { kind: 'agent' },
  ]) {
    await writeFile(join(root, 'status-override.json'), JSON.stringify({ target: { ...target, ...change } }));
    const checked = await h.reconcile();
    assert.deepEqual(checked.unresolved, report.unresolved);
    for (const id of report.unresolved)
      assert.equal((await h.lookup({ operationId: id })).effect, 'unverified');
  }
  await writeFile(join(root, 'status-override.json'), JSON.stringify({ target }));
  const checked = await h.reconcile();
  assert.deepEqual(checked.unresolved, []);
  assert.deepEqual((await h.result()).unresolved, []);
  for (const id of report.unresolved) assert.equal((await h.lookup({ operationId: id })).effect, 'committed');
  assert.equal((await ledger()).filter((x) => x.name === 'submit').length, 2);
});

test('MCP reconcile expiration starts no later queries and keeps lookup and report consistent', async (t) => {
  // The held first query proves cutoff. The recovery phase has enough time for
  // six separate real HTTP sessions and does not double as a throughput test.
  const { root, ledger, h, report } = await writeTrial(t, 3, 1500);
  await writeFile(join(root, 'status-hold-1'), '');
  const checked = await h.reconcile();
  assert.equal(checked.unresolved.length, 6);
  assert.equal((await ledger()).filter((x) => x.name === 'status').length, 1);
  await rm(join(root, 'status-hold-1'));
  await delay(180);
  assert.equal((await ledger()).filter((x) => x.name === 'status').length, 1);
  assert.deepEqual((await h.result()).unresolved, checked.unresolved);
  for (const id of report.unresolved)
    assert.equal((await h.lookup({ operationId: id })).effect, 'unverified');
  const recovered = await h.reconcile();
  assert.deepEqual(recovered.unresolved, []);
  assert.deepEqual((await h.result()).unresolved, []);
  assert.equal((await ledger()).filter((x) => x.name === 'status').length, 7);
  assert.equal((await ledger()).filter((x) => x.name === 'submit').length, 6);
});

test('MCP an expired negative status cannot overwrite a later confirmed reconciliation', async (t) => {
  const { root, ledger, h, report } = await writeTrial(t);
  await writeFile(
    join(root, 'status-override.json'),
    JSON.stringify({ state: 'rejected', effect: 'not_committed' }),
  );
  await writeFile(join(root, 'status-hold-1'), '');
  assert.equal((await h.reconcile()).unresolved.length, 2);
  await rm(join(root, 'status-override.json'));
  const latest = await h.reconcile();
  assert.deepEqual(latest.unresolved, []);
  await rm(join(root, 'status-hold-1'));
  await delay(80);
  for (const id of report.unresolved) assert.equal((await h.lookup({ operationId: id })).effect, 'committed');
  assert.deepEqual((await h.result()).unresolved, []);
  assert.ok((await h.result()).operations!.every((x) => x.effect === 'committed'));
  assert.equal((await ledger()).filter((x) => x.name === 'submit').length, 2);
});

test('an adapter ignoring cancellation cannot publish an expired reconciliation reply', async () => {
  const first = Promise.withResolvers<{
    operationId: string;
    state: 'rejected';
    effect: 'not_committed';
    receiptRef: string;
  }>();
  let submitted = 0,
    queried = 0;
  const service = defineMedium({
    name: 'service',
    attached: 'service',
    tools: [],
    grants: [{ topic: 'data', ops: ['submit'] }],
    connect: () => ({
      manifest: { submit: { topic: 'data', effect: 'write' as const } },
      capabilities: [],
      queryAfterReply: true,
      async invoke() {
        submitted++;
        return { value: null, effect: 'unverified' as const };
      },
      async resolve(id: string) {
        queried++;
        if (queried === 1) return first.promise;
        return {
          operationId: id,
          state: 'confirmed' as const,
          effect: 'committed' as const,
          receiptRef: 'new-proof',
        };
      },
      async disconnect() {},
    }),
  });
  const h = await startSwarm(
    {
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(async (p) => {
            const [{ medium }] = await p.bindings();
            await p.invoke(medium, 'submit', {}, { requestId: 'once' });
          }),
        },
      },
      timeout: 4000,
      cleanupMs: 30,
      until: 'initial-turns',
    },
    async (s) => {
      await s.spawn({ name: 'writer', profile: 'peer', prompt: null, use: [service] });
    },
  );
  const [id] = (await h.result()).unresolved;
  assert.deepEqual((await h.reconcile()).unresolved, [id]);
  assert.deepEqual((await h.reconcile()).unresolved, []);
  first.resolve({ operationId: id, state: 'rejected', effect: 'not_committed', receiptRef: 'old-proof' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await h.lookup({ operationId: id })).effect, 'committed');
  const report = await h.result();
  assert.deepEqual(report.unresolved, []);
  assert.equal(report.operations![0].effect, 'committed');
  assert.equal(queried, 2);
  assert.equal(submitted, 1);
});
