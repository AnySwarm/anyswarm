import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { advertisedTools, outputs, sha256, trialRoute, type RequestReceipt } from '../../../benchmarks/expressiveness/route.js';
import { verifyExchanges } from '../../../benchmarks/expressiveness/checks/audit.js';

test('Codex nested tool declarations and output blocks preserve an exact response digest', () => {
  const declaration = (name: string) => 'declare const tools: { ' + name + '(args: {}): Promise<unknown>; };';
  const result = '[{"version":3}]';
  const input = [
    { type: 'message', role: 'user', content: declaration('fake') },
    { type: 'additional_tools', tools: [{ name: 'functions', tools: [
      { name: 'exec', description: declaration('marker') + '\n' + declaration('custom') },
      { name: 'wait' },
    ] }] },
    { type: 'custom_tool_call_output', call_id: 'outer', output: [
      { type: 'input_text', text: 'Done' }, { type: 'input_text', text: result },
    ] },
  ];
  assert.deepEqual(advertisedTools({ input }), ['functions', 'exec', 'marker', 'custom', 'wait']);
  assert.ok(outputs(input).some(r => r.id === 'outer' && r.digest === sha256(result)));
  assert.deepEqual(outputs(input, new Set(['outer'])), []);
  assert.ok(!JSON.stringify(outputs(input)).includes('version'));
});

test('the model relay scopes credentials to a live activation and fixes the provider route', async t => {
  const received: { auth?: string; body: any; cookie?: string }[] = [];
  const traces: RequestReceipt[] = [];
  const api = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    received.push({ auth: req.headers.authorization, body: JSON.parse(body), cookie: req.headers.cookie });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: response.completed\ndata: {"type":"response.completed","resp');
    res.end('onse":{"model":"test","usage":{"input_tokens":5,"output_tokens":3}}}\n\n');
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const route = await trialRoute({
    listen: '127.0.0.1', model: 'test', effort: 'medium',
    upstream: 'http://127.0.0.1:' + (api.address() as AddressInfo).port + '/v1/responses',
    headers: { authorization: 'Bearer shared-upstream' }, observe: receipt => traces.push(receipt),
  });
  t.after(() => route.close());
  const request = (apiKey: string, model = 'test', effort = 'medium') => fetch(route.baseUrl + '/responses', {
    method: 'POST', headers: { authorization: 'Bearer ' + apiKey, cookie: 'do-not-forward' },
    body: JSON.stringify({ model, reasoning: { effort }, stream: true, store: false, input: [
      { type: 'function_call_output', call_id: 'read123', output: 'private-fragment' },
    ] }),
  });
  const first = route.issue('one', 'a');
  assert.equal((await request(first)).status, 403);
  route.start(10000);
  assert.equal((await request('bad')).status, 401);
  assert.equal((await request(first, 'other')).status, 400);
  assert.equal((await request(first, 'test', 'low')).status, 400);
  const answer = await request(first);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /input_tokens/);
  route.revoke('a');
  assert.equal((await request(first)).status, 401);
  const second = route.issue('two', 'b');
  route.seal();
  assert.equal((await request(second)).status, 403);
  assert.equal(received.length, 1);
  assert.equal(received[0].auth, 'Bearer shared-upstream');
  assert.equal(received[0].cookie, undefined);
  assert.deepEqual(received[0].body.reasoning, { effort: 'medium' });
  assert.equal(traces.length, 1);
  assert.equal(traces[0].agent, 'one');
  assert.equal(traces[0].activation, 'a');
  assert.equal(traces[0].responseModel, 'test');
  assert.equal(traces[0].status, 'completed');
  assert.equal(traces[0].usage?.input_tokens, 5);
  assert.equal(traces[0].results[0].id, 'read123');
  assert.ok(!JSON.stringify(traces).includes('private-fragment'));
  assert.ok(!JSON.stringify(traces).includes(first));
});

test('a local MCP client wrapper can be correlated to the actual tool result without retaining the transcript', async () => {
  const { outputDigests, sha256 } = await import('../../../benchmarks/expressiveness/route.js');
  const value = JSON.stringify({ text: 'test entry' });
  assert.ok(outputDigests(value + '\n[exit 0, 0.2s]').includes(sha256(value)));
  assert.ok(!outputDigests('different').includes(sha256(value)));
});

test('a truncated stream cannot execute a partial action and the next complete response is sent exactly once', async t => {
  const requests: string[] = [];
  const traces: RequestReceipt[] = [];
  let mode = 'truncated';
  const api = createServer(async (req,res) => {
    let payload = '';
    for await (const bytes of req) payload += bytes;
    requests.push(payload);
    if (mode === 'denied') { res.writeHead(403).end(); return; }
    res.writeHead(200, { 'content-type':'text/event-stream' });
    if (mode === 'incomplete') {
      res.end('data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n');
    } else if (mode === 'truncated') {
      mode = 'ready';
      res.end('data: {"type":"response.output_item.done","item":{"call_id":"never-deliver","name":"write"}}\n\n');
    } else {
      res.end('data: {"type":"response.completed","response":{"model":"test","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ready"}]}]}}\n\n');
    }
  });
  api.listen(0,'127.0.0.1'); await once(api,'listening');
  t.after(() => api.close());
  const route = await trialRoute({
    listen:'127.0.0.1', model:'test', effort:'medium', headers:{},
    upstream:'http://127.0.0.1:'+(api.address() as AddressInfo).port+'/v1/responses', observe: event => traces.push(event),
  });
  t.after(() => route.close());
  route.start(10000);
  const token=route.issue('a','1');
  const run = async () => fetch(route.baseUrl+'/responses', {
    method:'POST', headers:{authorization:'Bearer '+token}, body: JSON.stringify({model:'test',stream:true}),
  });
  const output = await (await run()).text();
  assert.doesNotMatch(output,/never-deliver/);
  assert.match(output,/ready/);
  assert.equal(requests.length,2);
  assert.equal(requests[0],requests[1]);
  assert.deepEqual(traces.map(row=>row.status),['incomplete','completed']);
  assert.deepEqual(traces.map(row=>row.forwarded),[false,true]);
  assert.equal(traces[1].finalTextBytes,5);
  verifyExchanges(traces);
  assert.throws(() => verifyExchanges([traces[0],{ ...traces[1],digest:'changed' }]), /changed intent/);
  assert.throws(() => verifyExchanges([...traces,{ ...traces[1],attempt:3 }]), /after delivery/);
  assert.throws(() => verifyExchanges([{ ...traces[0],forwarded:true }]), /without completion/);
  mode='denied';
  assert.equal((await run()).status,502);
  mode='incomplete';
  assert.equal((await run()).status,502);
  assert.equal(requests.length,4,'no retry of a refused request or a declared output limit');
  assert.equal(traces[3].status,'incomplete');
  assert.equal(traces.filter(row=>row.status==='completed').length,1);
});

test('revocation in the retry interval prevents a replacement upstream request', async t => {
  let received=0;
  const api=createServer(async (request,response)=>{
    for await (const _ of request) { /* drain */ }
    received++;response.writeHead(503).end();
  });
  api.listen(0,'127.0.0.1');await once(api,'listening');t.after(()=>api.close());
  const route=await trialRoute({listen:'127.0.0.1',model:'test',effort:'medium',headers:{},
    upstream:'http://127.0.0.1:'+(api.address() as AddressInfo).port+'/v1/responses',
    observe:()=>route.revoke('a')});
  t.after(()=>route.close());
  route.start(10000);
  const token=route.issue('one','a');
  const res=await fetch(route.baseUrl+'/responses',{ method:'POST',headers:{authorization:'Bearer '+token},
    body:JSON.stringify({model:'test'}) });
  assert.ok(!res.ok);
  assert.equal(received,1);
});

test('a scoped source gateway starts its clock on an authorized request only',async t=>{
  const gateway=await trialRoute({
    listen:'127.0.0.1',upstream:'http://127.0.0.1:1/v1/responses',model:'local',effort:'medium',
    headers:{},observe(){throw Error('Unroutable payload reached the upstream');},startOnRequestMs:5000,
  });
  t.after(()=>gateway.close());
  const post=(key:string)=>fetch(gateway.baseUrl+'/responses',{
    method:'POST',headers:{authorization:'Bearer '+key},body:'{}',
  });
  assert.equal((await post('unknown')).status,401);
  assert.equal(gateway.remainingMs(),0);
  const ticket=gateway.issue('team','gateway');
  assert.equal((await post(ticket)).status,400);
  assert.ok(gateway.remainingMs()>0);
  assert.throws(()=>gateway.start(5000));
  gateway.seal();
  assert.equal((await post(ticket)).status,403);
  assert.equal(gateway.remainingMs(),0);
});
