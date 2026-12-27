import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Action } from '../../src/adapters/index.js';
import { httpMedium } from '../../src/http/index.js';
import { createHost } from '../../src/run/index.js';

const operations = { save: { topic: 'items', effect: 'write' }, find: { topic: 'items', effect: 'read' } } as const;
const action: Action = {
  medium: { kind: 'medium', id: 'remote', run: 'run', generation: 1 },
  subject: 'worker', generation: 1, grantVersion: 2, operationId: 'op-1', attemptId: 'try-1',
  op: 'save', input: { query: 'work' }, signal: new AbortController().signal,
};

async function serve(t: TestContext, listener: RequestListener) {
  const server = createServer(listener);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

test('HTTP deployment owns authority, destination and operation metadata', async t => {
  const received: { url?: string; auth?: string; key?: string | string[]; body: unknown }[] = [];
  const url = await serve(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, auth: req.headers.authorization, key: req.headers['idempotency-key'], body: JSON.parse(body) });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ operationId: action.operationId, value: 'done', effect: 'committed' }));
  });
  const deployment = { operations: structuredClone(operations), token: 'local-only', url: url + '/call' };
  const make = httpMedium(deployment);
  deployment.url = url + '/ignored';
  deployment.token = 'changed';
  Object.assign(deployment.operations.save, { topic: 'different', effect: 'read' });
  const service = make();
  assert.deepEqual(service.capabilities, []);
  assert.equal(service.resolve, undefined);
  assert.deepEqual(service.manifest, operations);
  const input = { subject: 'pretend', url: 'http://invalid.example', method: 'GET', topic: 'private' };
  assert.deepEqual(await service.invoke({ ...action, input }), { effect: 'unverified', value: 'done' });
  assert.deepEqual(received[0], {
    url: '/call', auth: 'Bearer local-only', key: action.operationId,
    body: {
      operationId: action.operationId, attemptId: 'try-1', subject: 'worker', generation: 1, grantVersion: 2,
      medium: action.medium, op: 'save', topic: 'items', input,
    },
  });
  await assert.rejects(service.invoke({ ...action, op: 'toString' }), { code: 'DENIED' });
  await service.disconnect();
  await assert.rejects(service.invoke(action), { code: 'CLOSING' });
  const next = make();
  assert.equal((await next.invoke({ ...action, op: 'find' })).effect, 'none');
  assert.equal(received.length, 2);
  await next.disconnect();
});

test('durable recovery resolves only matching HTTP receipts and never replays a lost POST', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'http-medium-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const writes: string[] = [];
  const probes: string[] = [];
  const url = await serve(t, async (req, res) => {
    if (req.method === 'POST') {
      let data = '';
      for await (const chunk of req) data += chunk;
      writes.push(JSON.parse(data).operationId);
      // The application accepted this write, but the HTTP response was lost.
      res.destroy();
      return;
    }
    const operationId = new URL(req.url!, 'http://localhost').searchParams.get('operationId');
    probes.push(req.url!);
    const reply = { operationId, state: 'confirmed', effect: 'committed', receiptRef: 'trusted' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(probes.length === 1 ? { ...reply, operationId: 'other' }
      : probes.length === 2 ? { ...reply, receiptRef: '' } : reply));
  });
  const host = () => createHost({
    directory, durable: true, version: 'http-v1', profiles: {},
    attached: { remote: httpMedium({ url, statusUrl: url + '/status', operations, token: 'private-test-token' }) },
  });
  const req = (requestId: string) => ({ requestId });
  const handle = await host().start({
    name: 'external',
    async setup(s) {
      const m = await s.mount('catalog', { adapter: 'remote', ownership: 'attached', config: {} }, req('remote'));
      const end = await s.mount('end', { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['end'] } }, req('end'));
      await s.finishOn({ medium: end, topic: 'end' }, req('finish'));
      for (let attempt = 0; attempt < 2; attempt++)
        await assert.rejects(s.invoke(m, 'save', { row: 'private-data' }, req('save')), { code: 'UNKNOWN' });
      await s.invoke(end, 'append', { topic: 'end', data: null }, req('complete'));
    },
  }, null, {
    maxMembers: 1, maxConcurrent: 1, maxActivations: 1, maxSubscriptions: 0,
    maxRedeliveries: 0, maxQueue: 1, turnMs: 5_000, deadlineMs: 10_000,
  }, req('run'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(writes.length, 1);
  assert.deepEqual(report.unresolved, writes);
  assert.doesNotMatch(new TextDecoder().decode(await handle.exportRecord()), /private-data|private-test-token/);
  for (let i = 0; i < 4; i++) {
    const recovered = await host().recover(handle.run, req('probe-' + i));
    assert.equal(recovered.kind, 'terminal');
    assert.deepEqual(recovered.report.unresolved, i < 2 ? writes : []);
  }
  assert.deepEqual(probes, Array(3).fill('/status?operationId=' + writes[0]));
  assert.equal(writes.length, 1);
  const review = await host().reopenForReview(handle.run);
  const status = await review.lookup({ operationId: writes[0] });
  assert.equal(status.effect, 'committed');
  assert.equal(status.receiptRef, 'trusted');
});

test('limits, redirects, malformed responses and reflected credentials fail closed', async t => {
  const seen: string[] = [];
  const url = await serve(t, (req, res) => {
    seen.push(req.url!);
    req.resume();
    if (req.url === '/redirect') return res.writeHead(307, { location: '/never' }).end();
    if (req.url === '/timeout') return;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url === '/invalid' ? '{' : JSON.stringify({
      operationId: action.operationId,
      value: req.url === '/large' ? 'x'.repeat(2048) : req.headers.authorization,
    }));
  });
  for (const address of ['http://example.org', 'https://u:p@example.org', 'invalid'])
    assert.throws(() => httpMedium({ url: address, operations }), { code: 'INVALID' });
  assert.throws(() => httpMedium({ url, statusUrl: 'https://example.org', operations }), { code: 'INVALID' });
  const tiny = httpMedium({ url, operations, maxBytes: 8 })();
  await assert.rejects(tiny.invoke(action), { code: 'FULL' });
  await tiny.disconnect();
  assert.equal(seen.length, 0);
  for (const path of ['/redirect', '/large', '/invalid', '/echo', '/timeout']) {
    const service = httpMedium({
      url: url + path, operations, token: 'private', maxBytes: 1024, timeoutMs: path === '/timeout' ? 100 : 2000,
    })();
    await assert.rejects(service.invoke(action), { code: 'UNKNOWN', operationId: action.operationId });
    await service.disconnect();
  }
  assert.ok(!seen.includes('/never'));
});

test('disconnect aborts in-flight transport and prevents new requests', { timeout: 5000 }, async t => {
  const received = Promise.withResolvers<void>();
  const url = await serve(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{');
    received.resolve();
  });
  const service = httpMedium({ url, operations, statusUrl: url })();
  const pending = assert.rejects(service.invoke(action), { code: 'UNKNOWN' });
  await received.promise;
  await service.disconnect();
  await pending;
  await assert.rejects(service.resolve!('op-2'), { code: 'CLOSING' });
});

test('an oversized HTTP envelope is rejected before creating a durable remote effect', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'http-preflight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let requests = 0;
  const url = await serve(t, (_req, res) => { requests++; res.destroy(); });
  const host = () => createHost({
    directory, durable: true, version: 'http-v1', profiles: {},
    attached: { remote: httpMedium({ url, operations }) },
  });
  const req = (requestId: string) => ({ requestId });
  const errors: string[] = [];
  const handle = await host().start({
    name: 'envelope',
    async setup(s) {
      const remote = await s.mount('catalog', { adapter: 'remote', ownership: 'attached', config: {} }, req('mount'));
      const end = await s.mount('end', { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['end'] } }, req('end'));
      await s.finishOn({ medium: end, topic: 'end' }, req('finish'));
      // JSON input fits. Trusted operation metadata takes the encoded POST over 64 KiB.
      for (let i = 0; i < 2; i++) {
        try { await s.invoke(remote, 'save', 'x'.repeat(65_400), req('save')); }
        catch (error) { errors.push((error as { code: string }).code); }
      }
      await s.invoke(end, 'append', { topic: 'end', data: null }, req('complete'));
    },
  }, null, {
    maxMembers: 1, maxConcurrent: 1, maxActivations: 1, maxSubscriptions: 0,
    maxRedeliveries: 0, maxQueue: 1, turnMs: 5000, deadlineMs: 10000,
  }, req('run'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(requests, 0);
  assert.deepEqual(errors, ['FULL', 'FULL']);
  assert.equal((await handle.lookup(req('save'))).state, 'rejected');
  assert.deepEqual(report.unresolved, []);
  const recovered = await host().recover(handle.run, req('recover'));
  assert.equal(recovered.kind, 'terminal');
  assert.deepEqual(recovered.report.unresolved, []);
});
