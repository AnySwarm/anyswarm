import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { localWorktree } from '../../../src/environments/index.js';
import { createRelayServer } from '../../../src/environments/relay-server.js';

async function sandbox(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-relay-'));
  const token = randomUUID();
  const relay = createRelayServer(localWorktree({ root }), token);
  const { server } = relay;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await relay.close(); await rm(root, { recursive: true, force: true }); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const headers = { 'x-anyswarm-environment-token': token, 'content-type': 'application/json' };
  const post = (path: string, data: unknown) => fetch(url + path, {
    method: 'POST', headers, body: JSON.stringify(data), signal: AbortSignal.timeout(10000),
  });
  const agent = { kind: 'agent', id: 'worker', run: 'run', generation: 1 };
  assert.equal((await post('/init', { agent, requestId: 'lease' })).status, 200);
  const command = { command: process.execPath, args: ['-e', `
    const rl = require('node:readline').createInterface({input:process.stdin});
    rl.once('line', line => { require('node:fs').writeFileSync('result',line); rl.close(); process.stdin.destroy(); });
  `] };
  const read = () => post('/read', { path: 'result', maxBytes: 4096 });
  async function partial(input: string) {
    const bytes = Buffer.from(JSON.stringify({ id: randomUUID(), command, input, order: 1 }));
    const at = bytes.indexOf(Buffer.from('中')) + 1;
    assert.ok(at > 0);
    const first = Promise.withResolvers<void>();
    server.prependOnceListener('request', req => req.once('data', () => first.resolve()));
    const req = request(url + '/execute', { method: 'POST', headers, signal: AbortSignal.timeout(10000) });
    const done = once(req, 'response');
    req.write(bytes.subarray(0, at));
    await first.promise;
    return async () => {
      req.end(bytes.subarray(at));
      const [response] = await done;
      response.resume();
      await once(response, 'end');
      return response.statusCode;
    };
  }
  return { post, partial, read, command };
}

test('the sandbox relay preserves a multibyte tool input split between HTTP chunks', async t => {
  const { partial, read } = await sandbox(t);
  const finish = await partial('中文交接');
  assert.equal(await finish(), 200);
  const response = await read();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '中文交接');
});

test('a confirmed stop fences an earlier delayed execute without blocking the next turn', async t => {
  const { partial, read, post, command } = await sandbox(t);
  const finish = await partial('中文交接');
  assert.deepEqual(await (await post('/stop', { order: 2 })).json(), { status: 'stopped', order: 2 });
  assert.equal(await finish(), 409, 'stop completed before this delayed writer could start');
  assert.equal((await read()).status, 409);
  const fresh = { id: randomUUID(), command, input: 'next', order: 3 };
  const response = await post('/execute', fresh);
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(await response.text()).status, 'settled');
  assert.equal(await (await read()).text(), 'next');
  assert.equal((await post('/execute', fresh)).status, 409, 'the same delivery cannot execute twice');
  assert.equal((await post('/stop', { order: 2 })).status, 409, 'an older stop cannot interrupt a new turn');
});

test('opted-in execute flushes headers before the first output and never sends heartbeats to a command',async t=>{
  const {post}=await sandbox(t);
  const request=post('/execute',{id:randomUUID(),order:1,heartbeat:true,input:'quiet',command:{
    command:process.execPath,args:['-e','setInterval(()=>{},60000)'],
  }});
  try {
    const reply=await Promise.race([request, new Promise<undefined>(resolve=>setTimeout(()=>resolve(undefined),1200).unref())]);
    assert.equal(reply?.status,200);
  } finally {
    const stopped=await post('/stop',{order:2});
    assert.equal((await stopped.json()).status,'stopped');
    await (await request).text();
  }
});
