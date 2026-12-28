import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { mcp, startSwarm, defineMedium } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

async function judgeService(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'judge-'));
  const child = spawn('python3', [join(process.cwd(), 'benchmarks/m21/judge.py'), root], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    await rm(root, { recursive: true, force: true });
  });
  const [port] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const url = 'http://127.0.0.1:' + String(port).trim() + '/mcp';
  async function ledger() {
    return (await readFile(join(root, 'ledger'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }
  return { root, url, ledger };
}
test('N06 four private v1 inputs remain bound across edits, two roles and authenticated calls', async (t) => {
  const { root, url, ledger } = await judgeService(t);
  const judge = await mcp(
    url,
    { check: 'read', reject: 'read' },
    { name: 'judge', roles: { peer: ['check'], reviewer: ['check', 'reject'] } },
  );
  const seen = new Map<string, string>();
  const files: string[] = [];
  const make = () => ({
    externalControl: true,
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium, grants }] = await p.bindings();
      const value = 'private-v1-' + p.self.id;
      const file = join(root, p.self.id);
      files.push(file);
      await writeFile(file, value);
      assert.deepEqual(
        grants[0].ops,
        p.cause.kind === 'start' && p.cause.value === 'peer' ? ['check'] : ['check', 'reject'],
      );
      await assert.rejects(p.invoke(medium, 'unlisted', { text: value }, { requestId: 'denied' }), {
        code: 'DENIED',
      });
      if (grants[0].ops.length === 1)
        await assert.rejects(p.invoke(medium, 'reject', { text: value }, { requestId: 'role' }), {
          code: 'DENIED',
        });
      await assert.rejects(p.invoke(medium, 'check', { text: 1 }, { requestId: 'invalid' }), {
        code: 'INVALID',
      });
      const { value: answer } = await p.invoke(
        medium,
        'check',
        { text: await readFile(file, 'utf8') },
        { requestId: 'check' },
      );
      seen.set(value, (answer as { digest: string }).digest);
    }),
  });
  const run = await startSwarm(
    { profiles: { peer: make(), reviewer: make() }, timeout: '12s', until: 'initial-turns' },
    async (s) => {
      for (const profile of ['peer', 'reviewer'])
        await s.spawn({ name: profile, count: 2, profile, prompt: profile, use: [judge.forRole(profile)] });
    },
  );
  t.after(async () => {
    await run.stop();
  });
  for (let i = 0; i < 400 && (await ledger()).length < 4; i++) await delay(10);
  assert.equal((await ledger()).length, 4);
  await Promise.all(files.map((file) => writeFile(file, 'v2')));
  await writeFile(join(root, 'ready'), '');
  const r = await run.result();
  assert.equal(r.outcome, 'completed');
  assert.equal(r.resources, 'released');
  assert.equal(seen.size, 4);
  for (const [text, digest] of seen) assert.equal(createHash('sha256').update(text).digest('hex'), digest);
  assert.equal(r.operations?.length, 4);
  assert.ok(r.operations?.every((o) => o.state === 'confirmed' && o.op === 'check' && o.turn));
  assert.equal(JSON.stringify(r).includes('private-v1'), false);
  assert.equal((await ledger()).filter((l) => l.name === 'check').length, 4);
});

test('N06 lost write replies are only reconciled by stored operation identity', async (t) => {
  const { url, ledger } = await judgeService(t);
  for (const resolve of [true, false]) {
    const judge = await mcp(
      url,
      { submit: 'write' },
      { name: 'judge', ...(resolve && { status: 'status' }) },
    );
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(async (p) => {
        const [{ medium }] = await p.bindings();
        for (let attempt = 0; attempt < 2; attempt++)
          await assert.rejects(p.invoke(medium, 'submit', { text: 'v1' }, { requestId: 'once' }), {
            code: 'UNKNOWN',
          });
      }),
    };
    const run = await startSwarm({ profiles: { peer }, timeout: '5s', until: 'initial-turns' }, async (s) => {
      await s.spawn({ name: 'p', profile: 'peer', prompt: null, use: [judge] });
    });
    const before = await run.result();
    const [id] = before.unresolved;
    assert.ok(id);
    assert.equal((await run.lookup({ operationId: id })).state, 'unknown');
    const r = await run.reconcile();
    assert.equal(r.unresolved.includes(id), !resolve);
    assert.equal((await run.lookup({ operationId: id })).state, resolve ? 'confirmed' : 'unknown');
    assert.equal((await ledger()).filter((l) => l.name === 'submit' && l.identity === id).length, 1);
  }
  assert.equal((await ledger()).filter((l) => l.name === 'submit').length, 2);
  assert.equal((await ledger()).filter((l) => l.name === 'status').length, 1);
});

test('unsupported declarations and malformed nested input fail before a managed effect', async () => {
  const check = (inputSchema: import('@anyswarm/core/build').Json) =>
    defineMedium({
      name: 'data',
      operations: { add: { effect: 'write', topic: 'store', inputSchema, description: 'append' } },
      run() {
        throw Error('must not run');
      },
    });
  assert.throws(() => check({ type: 'object', properties: { x: { type: 'magic' } } }));
  const d = check({
    type: 'object',
    properties: { x: { type: 'array', items: { type: 'integer' } } },
    required: ['x'],
    additionalProperties: false,
  });
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      for (const [i, value] of [{ x: ['a'] }, { x: [], unexpected: true }, {}].entries())
        await assert.rejects(
          p.invoke(medium, 'add', value as import('@anyswarm/core/build').Json, { requestId: 'bad' + i }),
          { code: 'INVALID' },
        );
    }),
  };
  const r = await startSwarm({ profiles: { peer }, timeout: 3000, until: 'initial-turns' }, async (s) => {
    await s.spawn({ name: 'p', profile: 'peer', prompt: null, use: [d] });
  });
  assert.equal((await r.result()).outcome, 'completed');
});

test('a stopped caller cannot close the shared Judge or turn a tool error into a verdict', async (t) => {
  const { url, ledger, root } = await judgeService(t);
  const judge = await mcp(
    url,
    { check: 'read', slow: 'read', reject: 'read', invalid: 'read' },
    { timeoutMs: 500 },
  );
  const done = Promise.withResolvers<void>();
  const peer = {
    provider: localProvider(),
    externalControl: true,
    externalInput: true,
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      if (p.cause.kind === 'start') {
        await p.invoke(medium, 'slow', { text: 'held' }, { requestId: 'hold' }).catch(() => {});
        return;
      }
      for (const op of ['reject', 'invalid', 'slow'])
        await assert.rejects(p.invoke(medium, op, { text: 'bad' }, { requestId: op }));
      const response = await p.invoke(medium, 'check', { text: 'next' }, { requestId: 'next' });
      assert.equal(
        (response.value as { digest: string }).digest,
        createHash('sha256').update('next').digest('hex'),
      );
      done.resolve();
    }),
  };
  let first!: import('@anyswarm/core').Member, other!: import('@anyswarm/core').Member;
  const run = await startSwarm({ profiles: { peer }, timeout: '6s' }, async (s) => {
    first = await s.spawn({ name: 'one', profile: 'peer', use: [judge], prompt: null });
    other = await s.spawn({ name: 'two', profile: 'peer', use: [judge] });
  });
  t.after(async () => {
    await run.stop();
  });
  await run.ready();
  for (let i = 0; i < 200 && !(await ledger()).length; i++) await delay(5);
  assert.equal((await ledger())[0].name, 'slow');
  await run.stopAgent(first);
  await writeFile(join(root, 'ready'), '');
  await run.input(other, 'next');
  await Promise.race([
    done.promise,
    run.result().then(() => assert.fail('peer never received the next reply')),
  ]);
  await run.stop();
  const report = await run.reconcile();
  assert.equal(report.resources, 'released');
  assert.equal((await ledger()).filter((l) => l.name === 'check').length, 1);
});

test('a returned unverified write needs a matching external receipt', async (t) => {
  const { root, url, ledger } = await judgeService(t);
  await writeFile(join(root, 'reply'), '');
  await writeFile(join(root, 'stale'), '');
  const judge = await mcp(url, { submit: 'write' }, { status: 'status' });
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(async (p) => {
      const [{ medium }] = await p.bindings();
      const reply = await p.invoke(medium, 'submit', { text: 'v1' }, { requestId: 'write' });
      assert.equal(reply.effect, 'unverified');
    }),
  };
  const handle = await startSwarm(
    { profiles: { peer }, timeout: 4000, until: 'initial-turns' },
    async (s) => {
      await s.spawn({ name: 'writer', profile: 'peer', prompt: null, use: [judge] });
    },
  );
  const report = await handle.result();
  const id = report.operations![0].operationId;
  assert.deepEqual(report.unresolved, [id]);
  assert.deepEqual((await handle.reconcile()).unresolved, [id]);
  await rm(join(root, 'stale'));
  assert.deepEqual((await handle.reconcile()).unresolved, []);
  assert.equal((await handle.lookup({ operationId: id })).effect, 'committed');
  assert.equal((await ledger()).filter((l) => l.name === 'submit').length, 1);
});
