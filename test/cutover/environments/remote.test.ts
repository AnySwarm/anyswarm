import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dockerEnvironment, openSandboxEnvironment } from '../../../src/environments/index.js';

const agent = { kind: 'agent', id: 'worker', run: 'run', generation: 1 } as const;
const request = { requestId: 'allocation' };

test('OpenSandbox uses metadata ownership, native line replies and confirmed deletion without storing management keys', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-http-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'management-key-must-stay-out-of-the-registry';
  let record: { id: string; metadata: Record<string, string>; status: { state: string } } | undefined;
  let token = '';
  let pending: ServerResponse | undefined;
  let lines = 0;
  let creations = 0;
  let slowVerification = false, verified = 0, stopped = 0;
  const order: number[] = [];
  let protocol = 2;
  let holdInit: PromiseWithResolvers<void> | undefined;
  const initializing = Promise.withResolvers<void>();
  let staleStop = false;
  let execution = '';
  let origin = '';
  const server = createServer(async (req, res) => {
    assert.equal(req.headers['open-sandbox-api-key'], secret);
    let text = '';
    for await (const part of req) text += part;
    const value = text ? JSON.parse(text) : undefined;
    const url = new URL(req.url!, origin);
    const json = (v: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (url.pathname === '/v1/sandboxes' && req.method === 'GET') {
      assert.ok(url.searchParams.get('metadata')?.startsWith('anyswarm.environment='));
      json({ items: record ? [record] : [], pagination: { page: 1, totalPages: record ? 1 : 0 } }); return;
    }
    if (url.pathname === '/v1/sandboxes' && req.method === 'POST') {
      creations++;
      assert.equal(value.metadata['anyswarm.environment'].length, 63);
      assert.equal(value.networkPolicy.defaultAction, 'deny');
      token = value.env.ANYSWARM_ENV_TOKEN;
      record = { id: 'native-sandbox', metadata: value.metadata, status: { state: 'Running' } };
      json(record, 202); return;
    }
    if (url.pathname === '/v1/sandboxes/native-sandbox') {
      if (req.method === 'GET') { verified++; if (slowVerification) await new Promise(resolve => setTimeout(resolve, 350)); }
      if (!record) { json({}, 404); return; }
      if (req.method === 'DELETE') { record = undefined; res.writeHead(204).end(); return; }
      json(record); return;
    }
    if (url.pathname === '/v1/sandboxes/native-sandbox/endpoints/49321') {
      assert.equal(url.searchParams.get('use_server_proxy'), 'true');
      json({ endpoint: origin + '/v1/sandboxes/native-sandbox/proxy/49321' }); return;
    }
    assert.equal(req.headers['x-anyswarm-environment-token'], token);
    const route = url.pathname.split('/').at(-1);
    if (route === 'health') { json({ version: protocol }); return; }
    if (route === 'init') {
      assert.deepEqual(value.agent, agent);
      if (holdInit) { initializing.resolve(); await holdInit.promise; }
      json({}); return;
    }
    if (route === 'execute') {
      order.push(value.order);
      assert.equal(value.command.command, '/usr/bin/node');
      assert.equal(value.input, 'start');
      execution = value.id;
      assert.match(execution, /^[a-f0-9-]{36}$/);
      pending = res;
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ type: 'line', id: execution + ':0', line: 'tool' }) + '\n'); return;
    }
    if (route === 'reply') {
      assert.deepEqual(value, { id: execution + ':0', line: 'result' }); lines++;
      pending!.end(JSON.stringify({ type: 'end', status: 'settled' }) + '\n'); pending = undefined; json({}); return;
    }
    if (route === 'stop') {
      stopped++; order.push(value.order);
      json({ status: 'stopped', order: staleStop ? value.order - 1 : value.order }); return;
    }
    if (route === 'read') { assert.equal(value.path, 'result.txt'); res.writeHead(200).end('output'); return; }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
  const events: { kind: string; resourceId: string }[] = [];
  const env = openSandboxEnvironment({ root, endpoint: origin, apiKey: secret, image: 'fixture', stopMs: 80, observe: event => events.push(event) });
  const stale = openSandboxEnvironment({ root, endpoint: origin, apiKey: secret, image: 'fixture', stopMs: 80 });
  const lease = await env.provider.allocate(agent, request, AbortSignal.timeout(10000));
  assert.equal(await stale.provider.find(agent, request), 'unknown');
  await assert.rejects(stale.provider.allocate({ ...agent, id: 'other' }, request, AbortSignal.timeout(1000)),
    { code: 'CONFLICT' }, 'an older registry snapshot must never overwrite the live owner');
  assert.deepEqual(await env.provider.allocate(agent, request, AbortSignal.timeout(10000)), lease);
  assert.equal(creations, 1);
  assert.deepEqual(await env.provider.find(agent, request), [lease]);
  assert.equal(await env.provider.find(agent, { requestId: 'other' }), 'unknown');
  assert.equal(await env.stop({ ...lease, generation: 2 }), 'unknown');
  assert.equal(await env.execute(lease, { command: '/usr/bin/node' }, {
    signal: AbortSignal.timeout(10000), input: 'start', async onLine(line) { assert.equal(line, 'tool'); return 'result'; },
  }), 'settled');
  assert.equal(lines, 1);
  assert.equal(new TextDecoder().decode(await env.readFile(lease, 'result.txt', 100)), 'output');
  const saved = readFileSync(join(root, 'environment.json'), 'utf8');
  assert.ok(!saved.includes(secret));
  assert.ok(!saved.includes('headers'));
  const checkedBefore = verified, stoppedBefore = stopped;
  slowVerification = true;
  const began = Date.now();
  assert.deepEqual(await Promise.all([env.stop(lease), env.stop(lease)]), ['unknown', 'unknown']);
  assert.ok(Date.now() - began < 250, 'the overall stop deadline includes provider verification');
  slowVerification = false;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(verified, checkedBefore + 1, 'duplicate stops share one verification');
  assert.equal(stopped, stoppedBefore, 'an expired verification cannot issue a late stop');
  assert.equal(await env.stop(lease), 'stopped');
  assert.deepEqual(order, [1, 2, 3], 'execute and confirmed stops issued in order');
  staleStop = true;
  assert.equal(await env.stop(lease), 'unknown', 'a previous stop receipt does not establish this one');
  staleStop = false;
  holdInit = Promise.withResolvers<void>();
  const reallocate = env.provider.allocate(agent, request, AbortSignal.timeout(5000));
  await initializing.promise;
  try {
    assert.equal(await env.provider.release(lease, { requestId: 'too-early' }), 'unknown');
    assert.equal(await env.provider.find(agent, request), 'unknown');
  } finally { holdInit.resolve(); await reallocate; holdInit = undefined; }
  const reopened = openSandboxEnvironment({ root, endpoint: origin, apiKey: secret, image: 'fixture', observe: event => events.push(event) });
  assert.equal(await reopened.stop(lease), 'stopped');
  assert.equal(order.at(-1), 5, 'orders survive repeated allocation and registry reopen');
  assert.equal(await env.stop(lease), 'unknown', 'reopening must not leave two writers');
  record!.status.state = 'Stopped';
  assert.deepEqual(await reopened.provider.find(agent, request), [lease]);
  assert.equal(await reopened.provider.release(lease, { requestId: 'release' }), 'released');
  assert.equal(await reopened.provider.release(lease, { requestId: 'again' }), 'released');
  assert.deepEqual(await reopened.provider.find(agent, request), []);
  assert.deepEqual(events.filter(event => event.kind !== 'stopped').map(event => event.kind), ['allocated','allocated','allocated','released']);
  assert.ok(events.every(event => event.resourceId === 'native-sandbox'));
  assert.ok(!readFileSync(join(root, 'environment.json'), 'utf8').includes(token));
  protocol = 1;
  const other = { ...agent, id: 'old-image' };
  await assert.rejects(reopened.provider.allocate(other, request, AbortSignal.timeout(5000)), { code: 'CONFLICT' });
  const leftovers = await reopened.provider.find(other, request);
  assert.ok(leftovers !== 'unknown' && leftovers.length === 1);
  assert.equal(await reopened.provider.release(leftovers[0], { requestId: 'cleanup' }), 'released');
});

test('environment configuration rejects host networking and remote plaintext credentials before execution', () => {
  assert.throws(() => dockerEnvironment({ root: '/tmp/unused', image: 'fixture', network: 'host' }));
  assert.throws(() => dockerEnvironment({ root: '/tmp/unused', image: 'fixture', network: 'container:someone' }));
  assert.throws(() => openSandboxEnvironment({ root: '/tmp/unused', endpoint: 'http://example.invalid', image: 'fixture' }));
});

test('a lookup started before a retry cannot finalize an unissued create during that retry',{timeout:10000},async t=>{
 const {remoteEnvironment}=await import('../../../src/environments/remote.js');
 const root=mkdtempSync(join(tmpdir(),'retry-create-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 const starting=Promise.withResolvers<void>(),issueNow=Promise.withResolvers<void>();
 let lookups=0,creates=0;
 const env=remoteEnvironment({root},{
   kind:'fixture',configuration:'test',tracksCreate:true,
   async find(){
     if(++lookups===2){entered.resolve();await resume.promise;}
     return [];
   },
   async create(_id,_token,_signal,_project,issue){
     if(++creates===1)throw Error('preparation failed');
     starting.resolve();
     await issueNow.promise;
     issue!();
     throw Error('issued but lost');
   },
   async verify(){return 'unknown';},async remove(){return 'unknown';},
 });
 const allocate=()=>env.provider.allocate(agent,request,AbortSignal.timeout(5000));
 await assert.rejects(allocate(),/preparation failed/);
 const old=env.provider.find(agent,request);
 await entered.promise;
 const retry=assert.rejects(allocate(),/issued but lost/);
 await starting.promise;
 resume.resolve();
 const observed=await old;
 issueNow.resolve();
 await retry;
 assert.equal(observed,'unknown');
 assert.equal(await env.provider.find(agent,request),'unknown');
 await assert.rejects(allocate(),{code:'CONFLICT'});
 assert.equal(creates,2);
});
