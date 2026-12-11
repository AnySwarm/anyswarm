import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ResponsesBudgetGateway } from '../src/core/model/responses-budget-gateway.js';

const model = 'gpt-6.1-sol';

function completion(usage = { input_tokens: 4, output_tokens: 3 }) {
  return 'event: response.completed\ndata: ' +
    JSON.stringify({ type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', model, usage } }) + '\n\n';
}

test('explicit null time policy preserves natural provider output parameters without a synthetic clamp', async t => {
  const { call, gateway, requests } = await fixture(t, undefined, { timeBounds: { requestTimeoutMs: 2000, maxOutputTokens: null } });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'natural' });
  for (const maximum of [undefined, 128000]) {
    const response = await call(token, `natural-${maximum ?? 'absent'}`, { model, input: 'controlled', stream: true,
      ...(maximum === undefined ? {} : { max_output_tokens: maximum }) });
    assert.equal(response.status, 200); await response.text();
    assert.equal(requests.at(-1).body.max_output_tokens, maximum);
    assert.equal(Object.hasOwn(requests.at(-1).body, 'max_output_tokens'), maximum !== undefined);
  }
});

async function fixture(t, fn, { timeBounds = { requestTimeoutMs: 2000, maxOutputTokens: 20 }, executor = 'pi', beginTrace = undefined, onDiagnostic = undefined, fetchImpl = undefined, transport = undefined } = {}) {
  const requests = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.setHeader('content-type', 'text/event-stream');
    if (fn) fn(req, res); else res.end(completion());
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const db = new DatabaseSync(':memory:');
  const upstreamOptions = {
    url: `http://127.0.0.1:${upstream.address().port}/v1/responses`, model,
    headers: { authorization: 'Bearer host-secret', 'x-openai-actor-authorization': 'host-actor' },
  };
  const options = { db, upstream: upstreamOptions, timeBounds, executor, transport, beginTrace, onDiagnostic, ...(fetchImpl ? { fetchImpl } : {}),
    validateAgent: () => ({ phase: 'work', deadline: Date.now() + timeBounds.requestTimeoutMs }) };
  const gateway = new ResponsesBudgetGateway(options);
  const { baseUrl } = await gateway.start();
  t.after(async () => {
    await gateway.stop();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
    db.close();
  });
  const call = (token, id, body = { model, input: 'prove' }, request = {}) => fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', authorization: `Bearer ${token}`,
      'x-anyswarm-request-id': id, 'x-openai-actor-authorization': 'guest injection',
    },
    body: JSON.stringify(body),
    ...request,
  });
  return { db, gateway, baseUrl, requests, options, call };
}

test('time-bounded Responses uses Runtime credentials and replays only observed usage', async t => {
  const { db, gateway, call, requests } = await fixture(t, (_, response) => {
    response.end(requests.length === 1 ? completion() : 'event: unrecognized\ndata: {}\n\n');
  }, { timeBounds: { requestTimeoutMs: 1000, maxOutputTokens: 64 } });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
  assert.throws(() => gateway.issueToken({ missionId: 'm', agentId: 'b' }), /trusted Runtime\/Agent binding/);
  const body = { model, input: 'prove', max_output_tokens: 100 };
  assert.equal((await call(token, 'one', body)).status, 200);
  assert.equal(await (await call(token, 'one', body)).text(), completion());
  assert.equal((await call(token, 'one', { ...body, input: 'changed' })).status, 409);
  assert.equal((await call(token, 'two', { ...body, background: true })).status, 400);
  assert.equal((await call(token, 'two', body)).status, 200);
  assert.equal((await call(token, 'two', body)).status, 409);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body.max_output_tokens, 64);
  assert.equal(requests[0].headers.authorization, 'Bearer host-secret');
  assert.deepEqual({ ...gateway.observedUsage('r') }, { requests: 2, requests_with_usage: 1, unknown_requests: 1,
    pending_requests: 0, observed_input_tokens: 4, observed_output_tokens: 3 });
  const rows = db.prepare('SELECT cost, input_tokens, output_tokens FROM runtime_model_attempts ORDER BY request_id').all();
  assert.deepEqual(rows.map(row => ({ ...row })), [{ cost: null, input_tokens: 4, output_tokens: 3 },
    { cost: null, input_tokens: null, output_tokens: null }]);
  gateway.revokeToken(token);
  assert.equal((await call(token, 'three')).status, 401);
});

test('a request cap applies across Agents and counts attempts of unknown outcome', async t => {
  const { gateway, call, requests } = await fixture(t, (_, response) => {
    response.end(requests.length === 1 ? completion() : 'event: unrecognized\ndata: {}\n\n');
  }, { timeBounds: { requestTimeoutMs: 2000, maxOutputTokens: 20, maxRequests: 2 } });
  const first = gateway.issueToken({ runtimeId: 'r', agentId: 'first' });
  const second = gateway.issueToken({ runtimeId: 'r', agentId: 'second' });
  assert.equal(await (await call(first, 'one')).text(), completion());
  await (await call(second, 'two')).text();
  assert.equal(await (await call(first, 'one')).text(), completion());
  const denied = await call(second, 'three');
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).error.code, 'runtime_request_limit');
  assert.equal(requests.length, 2);
  assert.equal(gateway.observedUsage('r').unknown_requests, 1);
});

test('validates actual Pi Responses item shapes, forwards only configured credentials, and replays receipt', async t => {
  const { gateway, call, requests } = await fixture(t);
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
  const body = {
    model, stream: true, store: false, max_output_tokens: 30, prompt_cache_key: 'pi-session',
    input: [
      { role: 'developer', content: 'Be useful.' },
      { role: 'user', content: [{ type: 'input_text', text: 'prove' }] },
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'encrypted' },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'proof' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok', annotations: [] }] },
    ],
    tools: [{ type: 'function', name: 'read', parameters: { type: 'object' }, strict: false }],
    include: ['reasoning.encrypted_content'], reasoning: { effort: 'high', summary: 'auto' },
  };
  const result = await call(token, 'one', body);
  assert.equal(result.status, 200);
  const receipt = await result.text();
  const replay = await call(token, 'one', body);
  assert.equal(replay.status, 200);
  assert.equal(await replay.text(), receipt);
  const conflict = await call(token, 'one', { ...body, input: 'changed' });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'request_payload_conflict');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.max_output_tokens, 20);
  assert.equal(requests[0].headers.authorization, 'Bearer host-secret');
  assert.equal(requests[0].headers['x-openai-actor-authorization'], 'host-actor');
  assert.deepEqual({ ...gateway.observedUsage('r') }, { requests: 1, requests_with_usage: 1, unknown_requests: 0,
    pending_requests: 0, observed_input_tokens: 4, observed_output_tokens: 3 });
  assert.equal(gateway.revokeToken(token), true);
  assert.equal((await call(token, 'one', body)).status, 401);
});

test('accepts pinned Codex client metadata without forwarding it upstream', async t => {
  const { gateway, call, requests } = await fixture(t, undefined, { executor: 'codex' });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'codex' });
  const input = { model, input: 'codex', client_metadata: {
    thread_id: 'thread', root_turn_id: 'turn', turn_id: 'turn', session_id: 'session',
    'x-codex-window-id': 'window', 'x-codex-installation-id': 'install', 'x-codex-turn-metadata': '{}',
  } };
  const admitted = await call(token, 'codex-turn', input);
  assert.equal(admitted.status, 200);
  await admitted.text();
  assert.equal(Object.hasOwn(requests[0].body, 'client_metadata'), false);
  assert.equal(requests[0].headers.authorization, 'Bearer host-secret');
  assert.equal((await call(token, 'codex-turn', { ...input, client_metadata: { ...input.client_metadata, turn_id: 'other' } })).status, 409);
  for (const client_metadata of [{ arbitrary: 'forward' }, { session_id: { nested: 'payload' } }]) {
    assert.equal((await call(token, 'unsupported', { ...input, client_metadata })).status, 400);
  }
  assert.equal(requests.length, 1);
  const pi = await fixture(t);
  const piToken = pi.gateway.issueToken({ runtimeId: 'r', agentId: 'pi' });
  assert.equal((await pi.call(piToken, 'pi-turn', input)).status, 400);
  assert.equal(pi.requests.length, 0);
});

test('Codex can continue after a provider reasoning summary omits content', async t => {
  const { gateway, call, requests } = await fixture(t, undefined, { executor: 'codex' });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'codex' });
  const reasoning = {
    type: 'reasoning', id: 'rs_provider',
    summary: [{ type: 'summary_text', text: 'Use the requested tool.' }],
    encrypted_content: null,
  };
  const toolHistory = [
    { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'tool result' },
  ];
  const response = await call(token, 'continue', { model, input: [{ ...reasoning, content: null }, ...toolHistory] });
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(requests[0].body.input, [reasoning, ...toolHistory]);
  const withContent = await call(token, 'unsupported', {
    model, input: [{ ...reasoning, content: [{ type: 'reasoning_text', text: 'unsupported' }] }, ...toolHistory],
  });
  assert.equal(withContent.status, 400);
  assert.equal(requests.length, 1);
});

test('Responses continuation accepts replayed output text with empty log probabilities', async t => {
  const { gateway, call, requests } = await fixture(t);
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'peer' });
  const text = { type: 'output_text', text: 'I will check the board.', annotations: [] };
  const replay = { type: 'message', role: 'assistant', content: [text] };
  const callItem = { type: 'function_call', call_id: 'call_1', name: 'bash', arguments: '{}' };
  const result = { type: 'function_call_output', call_id: 'call_1', output: 'board checked' };
  const input = logprobs => [{ ...replay, content: [{ ...text, logprobs }] }, callItem, result];
  const response = await call(token, 'continue', { model, input: input([]), reasoning: { effort: 'medium' } });
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(requests[0].body.input, [replay, callItem, result]);
  assert.equal((await call(token, 'unsupported', { model, input: input([{ token: 'check', logprob: -1 }]) })).status, 400);
  assert.equal(requests.length, 1);
});

test('rejects alternate routes, tools, remote inputs, tier and stateful Responses modes', async t => {
  const { gateway, call, requests } = await fixture(t);
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
  for (const patch of [
    { model: 'other' }, { background: true }, { conversation: 'conv_1' }, { previous_response_id: 'resp_1' },
    { service_tier: 'priority' }, { tools: [{ type: 'web_search' }] },
    { tools: [{ type: 'function', name: 'remote', parameters: { $ref: 'https://example.com/a' } }] },
    { input: [{ type: 'item_reference', id: 'ref_1' }] },
    { input: [{ type: 'reasoning', summary: [], content: [{ type: 'input_image', image_url: 'https://example.com/a' }] }] },
    { input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://example.com/a' }] }] },
  ]) {
    assert.equal((await call(token, 'one', { input: 'x', ...patch })).status, 400);
  }
  assert.equal(requests.length, 0);
});

test('concurrent requests retain unknown usage and reject replay after gateway restart', async t => {
  const { db, gateway, call, requests, options } = await fixture(t, (_req, res) => res.end('data: {}\n\n'));
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'c' });
  const work = await Promise.all(['1', '2', '3', '4'].map(id => call(token, id)));
  assert.deepEqual(work.map(r => r.status), [200, 200, 200, 200]);
  await Promise.all(work.map(r => r.text()));
  await gateway.stop();
  const next = new ResponsesBudgetGateway(options);
  const { baseUrl } = await next.start();
  t.after(() => next.stop());
  const nextToken = next.issueToken({ runtimeId: 'r', agentId: 'c' });
  const replay = await fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${nextToken}`, 'x-anyswarm-request-id': '4' },
    body: JSON.stringify({ model, input: 'prove' }),
  });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error.code, 'request_unknown');
  assert.equal(requests.length, 4);
  assert.deepEqual({ ...next.observedUsage('r') }, { requests: 4, requests_with_usage: 0, unknown_requests: 4,
    pending_requests: 0, observed_input_tokens: null, observed_output_tokens: null });
  assert.equal(db.prepare("SELECT count(*) AS n FROM runtime_model_attempts WHERE reason = 'no_trusted_terminal_usage'").get().n, 4);
  await next.stop();
});

test('stop terminates actual upstream stream and preserves unknown usage on disconnect', async t => {
  let confirmClosed;
  const closed = new Promise(resolve => { confirmClosed = resolve; });
  const { gateway, call, db } = await fixture(t, (_req, res) => {
    res.once('close', confirmClosed);
    res.write('data: {}\n\n');
  });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'c' });
  const result = await call(token, 'one');
  assert.equal(result.status, 200);
  const replayWhilePending = await call(token, 'one');
  assert.equal(replayWhilePending.status, 409);
  assert.equal((await replayWhilePending.json()).error.code, 'request_pending');
  await gateway.stop();
  await closed;
  const row = db.prepare('SELECT state, reason, input_tokens, output_tokens, cost FROM runtime_model_attempts').get();
  assert.deepEqual({ ...row }, { state: 'unknown', reason: 'transport_interrupted', input_tokens: null,
    output_tokens: null, cost: null });
});

test('requires time bounds and rejects the retired upstream financial contract', async t => {
  const { options } = await fixture(t);
  assert.throws(() => new ResponsesBudgetGateway({ ...options, timeBounds: undefined }), /time bounds/);
  const financial = { ...options, upstream: { ...options.upstream, contract: {} } };
  assert.throws(() => new ResponsesBudgetGateway(financial), /contract/);
});

test('locally installed Pi replays provider reasoning with empty content through the gateway over real SSE', async t => {
  const packageRoot = process.env.ANYSWARM_TEST_PI_AI_ROOT;
  if (!packageRoot) return t.skip('set ANYSWARM_TEST_PI_AI_ROOT to the installed Pi AI package');
  const { stream } = await import(new URL('dist/api/openai-responses.js', pathToFileURL(packageRoot + '/')));
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [{ type: 'summary_text', text: 'Fixture summary' }],
    encrypted_content: 'fixture-encrypted', content: [] };
  const { gateway, baseUrl, requests } = await fixture(t, (_request, response) => {
    response.end('event: response.output_item.done\ndata: ' +
      JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: reasoning }) + '\n\n' + completion());
  });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'c' });
  const provider = {
    id: model, name: model, api: 'openai-responses', provider: 'gpt_proxy', baseUrl,
    input: ['text'], reasoning: true, contextWindow: 500000, maxTokens: 128000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'prove' }], timestamp: 1 }];
  const result = await stream(provider, { systemPrompt: 'Solve', messages, tools: [] }, {
    apiKey: token, maxTokens: 20, reasoningEffort: 'high', maxRetries: 0,
  }).result();
  assert.equal(result.stopReason, 'stop', result.errorMessage);
  assert.equal(result.usage.output, 3);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.include[0], 'reasoning.encrypted_content');
  assert.equal(requests[0].body.max_output_tokens, 20);
  assert.deepEqual(JSON.parse(result.content.find(part => part.type === 'thinking').thinkingSignature), reasoning);
  const continued = await stream(provider, { systemPrompt: 'Solve', messages: [...messages, result,
    { role: 'user', content: [{ type: 'text', text: 'Continue' }], timestamp: 2 }], tools: [] }, {
    apiKey: token, maxTokens: 20, reasoningEffort: 'high', maxRetries: 0,
  }).result();
  assert.equal(continued.stopReason, 'stop', continued.errorMessage);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].body.input.find(item => item.type === 'reasoning'), reasoning);
});


test('rejected upstream HTTP responses retain safe diagnostics without changing Agent errors or unknown usage', async t => {
  const { db, gateway, call } = await fixture(t, (_, response) => {
    response.writeHead(503, { 'content-type': 'application/json', 'x-request-id': 'req_provider_fixture',
      'retry-after': '12', 'x-private-header': 'sensitive-header' });
    response.end('{"private":"sensitive-body"}');
  }, { timeBounds: { requestTimeoutMs: 1000, maxOutputTokens: 64 } });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
  const response = await call(token, 'http-rejected');
  assert.equal(response.status, 502);
  const error = await response.text();
  assert.match(error, /upstream_rejected/);
  assert.doesNotMatch(error, /sensitive|503|req_provider_fixture/);
  const row = db.prepare(`SELECT state, reason, settled, input_tokens, output_tokens, cost, upstream_request_id,
    upstream_status, upstream_content_type_valid, upstream_body_present, upstream_rejection_kind,
    upstream_retry_after_seconds FROM runtime_model_attempts`).get();
  assert.deepEqual({ ...row }, { state: 'unknown', reason: 'upstream_http_error', settled: 0,
    input_tokens: null, output_tokens: null, cost: null, upstream_request_id: 'req_provider_fixture',
    upstream_status: 503, upstream_content_type_valid: 0, upstream_body_present: 1,
    upstream_rejection_kind: 'non_2xx', upstream_retry_after_seconds: 12 });
  assert.equal(gateway.observedUsage('r').unknown_requests, 1);
  assert.equal((await call(token, 'http-rejected')).status, 409);
});


test('successful HTTP with non-SSE content retains a distinct rejection and discards unsafe Retry-After', async t => {
  const { db, gateway, call } = await fixture(t, (_, response) => {
    response.writeHead(200, { 'content-type': 'application/json; private=sensitive-header',
      'retry-after': 'sensitive-header' });
    response.end('{"private":"sensitive-body"}');
  }, { timeBounds: { requestTimeoutMs: 1000, maxOutputTokens: 64 } });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
  const response = await call(token, 'wrong-content-type');
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /sensitive|content.type/);
  assert.deepEqual({ ...db.prepare(`SELECT upstream_status, upstream_content_type_valid, upstream_body_present,
    upstream_rejection_kind, upstream_retry_after_seconds, state, reason FROM runtime_model_attempts`).get() },
  { upstream_status: 200, upstream_content_type_valid: 0, upstream_body_present: 1,
    upstream_rejection_kind: 'invalid_content_type', upstream_retry_after_seconds: null,
    state: 'unknown', reason: 'upstream_http_error' });
});


for (const scenario of [
  { name: 'rate limit', status: 429, contentTypeValid: 1, bodyPresent: 1, kind: 'non_2xx', retry: '86401', clientStatus: 429 },
  { name: 'missing response body', status: 204, contentTypeValid: 1, bodyPresent: 0, kind: 'missing_body',
    retry: 'Wed, 21 Oct 2030 07:28:00 GMT', clientStatus: 502 },
]) {
  test(`records upstream ${scenario.name} and leaves usage unknown`, async t => {
    const { db, gateway, call } = await fixture(t, (_, response) => {
      response.writeHead(scenario.status, { 'retry-after': scenario.retry });
      response.end();
    });
    const token = gateway.issueToken({ runtimeId: 'r', agentId: 'b' });
    const response = await call(token, 'rejected');
    assert.equal(response.status, scenario.clientStatus);
    await response.text();
    const row = db.prepare(`SELECT upstream_status, upstream_content_type_valid, upstream_body_present,
      upstream_rejection_kind, upstream_retry_after_seconds, state, reason, settled, cost FROM runtime_model_attempts`).get();
    assert.deepEqual({ ...row }, { upstream_status: scenario.status, upstream_content_type_valid: scenario.contentTypeValid,
      upstream_body_present: scenario.bodyPresent, upstream_rejection_kind: scenario.kind, upstream_retry_after_seconds: null,
      state: 'unknown', reason: 'upstream_http_error', settled: 0, cost: null });
  });
}


test('Host request diagnostics preserve upstream rejection while Guest response stays bounded', async t => {
  const results = [];
  const diagnostics = [];
  const { gateway, call, requests } = await fixture(t, (_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json', 'x-request-id': 'req_denied', 'retry-after': '4' });
    response.end('{"private":"sensitive-body"}');
  }, { beginTrace: () => ({ write: async () => {}, finish: async result => results.push(result) }),
    onDiagnostic: error => diagnostics.push(error) });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
  const response = await call(token, 'denied');
  assert.equal(response.status, 502);
  assert.ok(!(await response.text()).includes('req_denied'));
  assert.equal(requests.length, 1);
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].diagnostic, {
    schemaVersion: 1, layer: 'gateway', stage: 'upstream_response', category: 'upstream_rejected',
    runtimeId: 'r', agentId: 'a', modelRequestId: 'denied', upstreamStatus: 401,
    upstreamRequestId: 'req_denied', rejectionKind: 'non_2xx', retryAfterSeconds: 4,
    nextStep: 'check_host_credentials',
    facts: { dispatch: 'started', protocolCheck: 'not_performed', delivery: 'failed' },
  });
  assert.deepEqual(diagnostics[0].diagnostic, results[0].diagnostic);
  assert.ok(!JSON.stringify(diagnostics).includes('sensitive-body'));
});


for (const status of [400, 403, 429, 503]) {
  test(`Host exposes safe upstream ${status} without inventing request identity`, async t => {
    const diagnostics = [];
    const { call, gateway } = await fixture(t, (_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json', 'retry-after': 'private-value' });
      response.end('private-upstream-body');
    }, { onDiagnostic: error => diagnostics.push(error) });
    const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
    const response = await call(token, `rejection-${status}`);
    await response.text();
    const diagnostic = diagnostics[0].diagnostic;
    assert.equal(diagnostic.upstreamStatus, status);
    assert.equal(diagnostic.modelRequestId, `rejection-${status}`);
    assert.equal(diagnostic.upstreamRequestId, undefined);
    assert.equal(diagnostic.retryAfterSeconds, undefined);
    assert.ok(!JSON.stringify(diagnostics).includes('private-'));
  });
}

for (const [name, fetchImpl, category] of [
  ['missing body', async () => new Response(null, { status: 200 }), 'missing_body'],
  ['wrong format', async () => new Response('private', { headers: { 'content-type': 'application/json' } }), 'invalid_content_type'],
  ['missing terminal', async () => new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } }), 'terminal_missing'],
]) {
  test(`Host distinguishes ${name} and preserves unknown usage`, async t => {
    const diagnostics = [];
    const { call, gateway, db } = await fixture(t, undefined, { fetchImpl, onDiagnostic: error => diagnostics.push(error) });
    const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
    await (await call(token, 'format')).text();
    assert.equal(diagnostics[0].diagnostic.category, category);
    assert.equal(diagnostics[0].diagnostic.modelRequestId, 'format');
    assert.equal(db.prepare('SELECT settled FROM runtime_model_attempts').get().settled, 0);
  });
}

test('observed terminal survives downstream cancellation without settling usage', async t => {
  const finished = Promise.withResolvers();
  const { call, gateway, db } = await fixture(t, (_request, response) => response.write(completion()), {
    beginTrace: () => ({ write: async () => {}, finish: async result => finished.resolve(result) }),
  });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
  const response = await call(token, 'downstream');
  const reader = response.body.getReader();
  await reader.read();
  await reader.cancel();
  const result = await finished.promise;
  assert.equal(result.observedTerminalStatus, 'completed');
  assert.equal(result.terminalStatus, undefined);
  assert.equal(result.delivery, 'failed');
  assert.equal(result.protocolCheck, 'not_performed');
  assert.equal(result.diagnostic.facts.interruption, 'downstream_disconnect');
  assert.equal(db.prepare('SELECT settled FROM runtime_model_attempts').get().settled, 0);
});

test('strict transport preserves terminal observation and protocol failure after an illegal tail', async t => {
  const results = [];
  const transport = { id: 'strict-fixture', version: '1', path: '/v1/responses',
    validateUpstream: () => true, prepareRequest: payload => payload,
    stream: () => ({ accept(data) { if (data === 'done') return { status: 'completed', usage: { inputTokens: 2, outputTokens: 1 } }; } }),
  };
  const { call, gateway, db } = await fixture(t, (_request, response) => response.end('data: done\n\ndata: illegal\n\n'), {
    transport, beginTrace: () => ({ write: async () => {}, finish: async result => results.push(result) }),
  });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
  await call(token, 'strict').then(response => response.text()).catch(() => {});
  for (let retry = 0; results.length === 0 && retry < 20; retry++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(results[0].observedTerminalStatus, 'completed');
  assert.equal(results[0].protocolCheck, 'failed');
  assert.equal(results[0].diagnostic.category, 'protocol_error');
  assert.equal(results[0].diagnostic.stage, 'upstream_stream');
  assert.equal(db.prepare('SELECT settled FROM runtime_model_attempts').get().settled, 0);
});

test('Responses terminal without usage remains observed while existing settlement stays unknown', async t => {
  const results = [];
  const { call, gateway, db } = await fixture(t, (_request, response) => {
    response.end('data: ' + JSON.stringify({ type: 'response.completed', response: { model, status: 'completed' } }) + '\n\n');
  }, { beginTrace: () => ({ write: async () => {}, finish: async result => results.push(result) }) });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
  await (await call(token, 'no-usage')).text();
  assert.equal(results[0].observedTerminalStatus, 'completed');
  assert.equal(results[0].terminalStatus, undefined);
  assert.equal(results[0].diagnostic.facts.upstreamTerminal, 'completed');
  assert.equal(results[0].diagnostic.category, 'usage_unavailable');
  assert.equal(results[0].protocolCheck, 'not_performed');
  assert.equal(db.prepare('SELECT settled FROM runtime_model_attempts').get().settled, 0);
});


test('concurrent model request failures keep their own identities without input correlation', async t => {
  const diagnostics = [];
  const { call, gateway } = await fixture(t, (request, response) => {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end('{}');
  }, { onDiagnostic: error => diagnostics.push(error) });
  const token = gateway.issueToken({ runtimeId: 'r', agentId: 'a' });
  await Promise.all(['first', 'second'].map(async id => (await call(token, id, { model, input: id })).text()));
  assert.deepEqual(diagnostics.map(error => error.diagnostic.modelRequestId).sort(), ['first', 'second']);
  assert.ok(diagnostics.every(error => error.diagnostic.inputId === undefined && error.diagnostic.controlOperationId === undefined));
});
