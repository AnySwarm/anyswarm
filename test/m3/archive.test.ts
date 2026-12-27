import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute, preparePackageArchive } from '../fixtures/notes-installed-package.js';

test('G14: a fresh consumer of the tarball sends one real request and refuses a second beyond budget', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'program-gateway-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(dir);
  const root = join(dir, 'node_modules/@anyswarm/core');
  await mkdir(root, { recursive: true });
  await execute('tar', ['-xzf', archive, '--strip-components=1', '-C', root]);

  const received: unknown[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push([req.headers['idempotency-key'], JSON.parse(Buffer.concat(chunks).toString())]);
    res.end(JSON.stringify({ usage: { total_tokens: 7 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const { stdout } = await execute(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { createHost } from '@anyswarm/core/run';
      import { localProvider } from '@anyswarm/core/adapters';
      import { createModelGateway } from '@anyswarm/core/gateway';
      const pool = createModelGateway({
        routes: { writer: { url: 'http://127.0.0.1:${address.port}/responses', model: 'test', reserveUnits: 7 } },
        maxConcurrent: 1, maxConcurrentPerRun: 1, maxQueued: 1, maxQueuedPerRun: 1,
        maxUnits: 7, maxUnitsPerRun: 7, maxOperations: 2, timeoutMs: 3000,
      });
      const id = requestId => ({ requestId });
      let operationId, refusal;
      const executor = pool.executor(async (port, model) => {
        const first = await model.request('writer', { input: 'first' }, id('one'));
        operationId = first.operationId;
        try { await model.request('writer', { input: 'second' }, id('two')); }
        catch (error) { refusal = error.code; }
        const [out] = await port.bindings();
        await port.invoke(out.medium, 'append', { topic: 'done', data: operationId }, id('result'));
      });
      const host = createHost({ profiles: { writer: { provider: localProvider(), executor } } });
      const handle = await host.start({
        name: 'packaged-gateway',
        async setup(env) {
          const m = await env.mount('m', { ownership: 'owned', adapter: 'm1.stream', config: { topics: ['done'] } }, id('m'));
          const a = await env.spawn({ name: 'a', profile: 'writer' }, id('spawn'));
          await env.bind(a, m, [{ topic: 'done', ops: ['append'] }], { requestId: 'grant', ifVersion: 0 });
          await env.finishOn({ medium: m, topic: 'done' }, id('finish'));
          await env.activate(a, null, id('start'));
        },
      }, null, {
        maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 1,
        maxRedeliveries: 0, maxSubscriptions: 0, deadlineMs: 8000, turnMs: 5000,
      }, id('run'));
      const result = await handle.result();
      pool.close();
      const { totals } = pool.view.snapshot();
      console.log(JSON.stringify([operationId, refusal, result.outcome, result.resources,
        totals.dispatched, totals.chargedUnits, totals.reservedUnits]));
      `,
    ],
    { cwd: dir, timeout: 15000, env: { ...process.env, NODE_PATH: undefined, NODE_OPTIONS: undefined } },
  );
  const [operationId, ...report] = JSON.parse(stdout);
  assert.ok(typeof operationId === 'string' && operationId.length);
  assert.deepEqual(report, ['BUDGET', 'completed', 'released', 1, 7, 0]);
  assert.deepEqual(received, [[operationId, { model: 'test', input: 'first', stream: false }]]);
});
