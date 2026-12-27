import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { advertisedTools, outputs, sha256, trialRoute, type RequestReceipt } from '../../../benchmarks/expressiveness/route.js';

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
