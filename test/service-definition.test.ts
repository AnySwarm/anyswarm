import { serviceFromManifest } from '../src/core/services.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ServiceRegistry, httpService, inProcessService } from '../src/core/index.js';
import { createCoreBridge } from '../src/core/bridge.js';
import { snapshotServiceRegistry } from '../src/core/services.js';

async function bridgeFixture(t, registry, grants) {
  const records = [];
  const trace = [];
  const agent = { status: 'idle', profile: 'author', services: grants, accessVersion: 3 };
  const bridge = await createCoreBridge({
    runtimeId: 'run', configuration: { host: '127.0.0.1', publicUrl: 'http://127.0.0.1:{port}' },
    registrations: snapshotServiceRegistry(registry),
    getAgent: id => id === 'agent-1' ? agent : undefined,
    recordService: entry => records.push(entry), traceService: entry => trace.push(entry),
  });
  t.after(() => bridge.close());
  const { secretEnvironment } = bridge.credentialsForAgent('agent-1');
  const call = async request => (await fetch(bridge.publicUrl + '/call', {
    method: 'POST', headers: { authorization: 'Bearer ' + secretEnvironment.ANYSWARM_BRIDGE_TOKEN },
    body: JSON.stringify({ operation_id: 'logical-request', ...request }),
  })).json();
  return { call, records, trace, bridge, agent };
}

test('a simple registered interface validates strict empty input and projects a business value containing ok', async t => {
  let executions = 0;
  const services = new ServiceRegistry();
  services.register('board', inProcessService({
    description: 'Shared Board',
    operations: { read: { description: 'Read the Board' } },
  }, { read: () => { executions += 1; return { ok: false, records: [] }; } }), { toolMode: 'code' });
  const { call, trace } = await bridgeFixture(t, services, { board: ['read'] });

  const directory = await call({ operation: 'list_services' });
  assert.equal(directory.result.authorizationVersion, 3);
  assert.equal(directory.result.services[0].toolMode, 'code');

  const invalid = await call({ service_id: 'board', operation: 'read', payload: { extra: 1 } });
  assert.equal(invalid.error.code, 'SERVICE_INPUT_INVALID');
  assert.equal(invalid.meta.requestOutcome, 'not_executed');
  assert.equal(invalid.meta.failureSource, 'bridge');
  assert.equal(executions, 0);

  const success = await call({ service_id: 'board', operation: 'read', parent_operation_id: 'script' });
  assert.deepEqual(success.result, { ok: false, records: [] });
  assert.equal(success.ok, true);
  assert.equal(success.meta.requestOutcome, 'returned');
  assert.notEqual(success.meta.attemptId, invalid.meta.attemptId);
  assert.equal(executions, 1);
  assert.equal(trace.at(-1).parentOperationId, 'script');
  assert.deepEqual(trace.at(-1).meta, success.meta);
});

test('Bridge attributes denied Service attempts and records only framework facts for unauthenticated requests', async t => {
  const { call, records, trace, bridge, agent } = await bridgeFixture(t, new ServiceRegistry(), {});
  const unknown = await call({ service_id: 'unregistered', operation: 'write' });
  assert.equal(unknown.meta.requestOutcome, 'not_executed');
  assert.equal(trace.at(-1).service, 'unregistered');
  assert.deepEqual(trace.at(-1).meta, unknown.meta);
  assert.equal(records.at(-1).failureSource, 'bridge');

  agent.status = 'starting';
  const unavailable = await call({ service_id: 'unregistered', operation: 'read' });
  assert.equal(unavailable.meta.requestOutcome, 'not_executed');
  assert.equal(trace.at(-2).phase, 'started');
  assert.equal(trace.at(-1).phase, 'settled');
  assert.equal(trace.at(-1).caller.agentId, 'agent-1');

  const response = await fetch(bridge.publicUrl + '/call', {
    method: 'POST', headers: { authorization: 'Bearer private-invalid-token' }, body: '{"secret":"must-not-enter-trace"}',
  });
  assert.equal(response.status, 403);
  assert.equal(trace.at(-1).phase, 'rejected');
  assert.equal(trace.at(-1).caller, undefined);
  assert.equal(trace.at(-1).input, undefined);
});

test('registration and Bridge share the 128-character Service and operation name limit', async t => {
  const service = 's'.repeat(128);
  const operation = 'o'.repeat(128);
  const definition = name => inProcessService({ description: 'Read', operations: { [name]: { description: 'Read data' } } }, { [name]: () => 'ok' });
  const services = new ServiceRegistry();
  services.register(service, definition(operation));
  const { call } = await bridgeFixture(t, services, { [service]: [operation] });
  const reply = await call({ service_id: service, operation });
  assert.equal(reply.result, 'ok');
  assert.throws(() => services.register(service + 's', definition(operation)), { code: 'INVALID_CONTRACT' });
  assert.throws(() => services.register('other', definition(operation + 'o')), { code: 'INVALID_CONTRACT' });
});

test('an ordinary authenticated REST provider projects one business error consistently', async t => {
  let executions = 0;
  const upstream = createServer((request, response) => {
    executions += 1;
    assert.equal(request.method, 'GET');
    assert.match(request.url, /^\/(items|credential-echo)$/);
    assert.equal(request.headers.authorization, 'Bearer private-token');
    assert.equal(request.headers['x-agent'], 'agent-1');
    response.writeHead(request.url === '/items' ? 409 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.url === '/items' ? { revision: 2 } : { echo: request.headers.authorization }));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const services = new ServiceRegistry();
  services.register('board', httpService({ description: 'Board', operations: {
    read: { description: 'Read entries' }, credential_echo: { description: 'Exercise a credential echo at the public boundary' },
  } }, {
    url: 'http://127.0.0.1:' + upstream.address().port, token: 'private-token',
    operations: {
      read: (_input, context) => ({ method: 'GET', path: '/items', headers: { 'x-agent': context.caller.agentId } }),
      credential_echo: (_input, context) => ({ method: 'GET', path: '/credential-echo', headers: { 'x-agent': context.caller.agentId } }),
    },
    mapResponse: response => response.status === 200 ? { ok: true, result: response.body }
      : { ok: false, error: { code: 'OUTDATED_REVISION', message: 'The Board has changed', details: response.body, retryable: true } },
  }));
  const { call, records, trace } = await bridgeFixture(t, services, { board: ['read', 'credential_echo'] });
  const reply = await call({ service_id: 'board', operation: 'read' });
  assert.deepEqual(reply.error, { code: 'OUTDATED_REVISION', message: 'The Board has changed', details: { revision: 2 }, retryable: true });
  assert.equal(reply.meta.failureSource, 'service');
  assert.equal(reply.meta.requestOutcome, 'returned');
  assert.equal(records.at(-1).error.retryable, true);
  assert.equal(trace.at(-1).error.retryable, true);
  assert.equal(executions, 1);

  const leaked = await call({ service_id: 'board', operation: 'credential_echo' });
  assert.equal(leaked.error.code, 'SERVICE_OUTPUT_INVALID');
  assert.equal(leaked.meta.requestOutcome, 'unknown');
  assert.ok(!JSON.stringify(leaked).includes('private-token'));
  assert.ok(!JSON.stringify(trace.at(-1)).includes('private-token'));
  assert.equal(executions, 2);
});

test('MCP imports schema and preserves structured results and rich content through the Bridge', async t => {
  const calls = [];
  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    assert.equal(request.headers.authorization, 'Bearer mcp-credential');
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const message = JSON.parse(Buffer.concat(body));
    requests.push(message.method);
    if (!Object.hasOwn(message, 'id')) { response.writeHead(202).end(); return; }
    const results = {
      initialize: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Board', version: '1' } },
      'tools/list': { tools: [
        { name: 'Board.Read', description: 'Read entries over MCP', inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          outputSchema: { type: 'object', required: ['entries'], properties: { entries: { type: 'array', items: { type: 'string' } } } } },
        { name: 'Board.Reject', description: 'Return an error', inputSchema: { type: 'object', properties: {} } },
        { name: 'Board.Empty', description: 'Omit required output', inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object' } },
      ] },
    };
    if (message.method === 'tools/call') {
      calls.push(message.params);
      results['tools/call'] = message.params.name === 'Board.Read'
        ? { content: [{ type: 'text', text: 'one item' }, { type: 'image', mimeType: 'image/png', data: 'AA==' }], structuredContent: { entries: ['hello'] } }
        : message.params.name === 'Board.Reject'
          ? { isError: true, content: [{ type: 'text', text: 'Needs an approved public entry' }], structuredContent: { requirement: 'approved' } }
          : { content: [{ type: 'text', text: 'Missing structured data' }] };
    }
    const result = results[message.method];
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  const { mcpService } = await import('../src/core/index.js');
  const { buildServiceRegistration, replaceServiceInterface } = await import('../src/core/services.js');
  let registration = buildServiceRegistration('mcp-board', mcpService({ url: 'http://127.0.0.1:' + server.address().port + '/mcp', token: 'mcp-credential' }));
  assert.deepEqual(requests, []);
  const context = { runtimeId: 'run', serviceId: 'mcp-board', signal: new AbortController().signal, recordResource() {} };
  await registration.lifecycle.prepare(context);
  t.after(() => registration.lifecycle.stop(context));
  registration = replaceServiceInterface(registration, await registration.lifecycle.discover(context));
  const registry = new ServiceRegistry();
  registry.register(...serviceFromManifest(registration));
  const { call } = await bridgeFixture(t, registry, { 'mcp-board': ['board_read', 'board_reject', 'board_empty'] });

  const invalid = await call({ service_id: 'mcp-board', operation: 'board_read', payload: { author: 'imposter' } });
  assert.equal(invalid.meta.requestOutcome, 'not_executed');
  assert.equal(calls.length, 0);
  const result = await call({ service_id: 'mcp-board', operation: 'board_read' });
  assert.deepEqual(result.result, { entries: ['hello'] });
  assert.equal(result.content[1].type, 'image');
  assert.equal(calls[0]._meta['anyswarm.github.io/caller'].agentId, 'agent-1');
  const failure = await call({ service_id: 'mcp-board', operation: 'board_reject' });
  assert.deepEqual(failure.error.details, { requirement: 'approved' });
  assert.equal(failure.error.code, 'MCP_TOOL_ERROR');
  assert.equal(failure.meta.failureSource, 'service');
  assert.equal(failure.meta.requestOutcome, 'returned');
  const missing = await call({ service_id: 'mcp-board', operation: 'board_empty' });
  assert.equal(missing.error.code, 'SERVICE_OUTPUT_INVALID');
  assert.equal(missing.meta.requestOutcome, 'unknown');
  assert.equal(missing.meta.failureSource, 'bridge');
  assert.equal(calls.length, 3);
});
