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
  const bridge = await createCoreBridge({
    runtimeId: 'run', configuration: { host: '127.0.0.1', publicUrl: 'http://127.0.0.1:{port}' },
    registrations: snapshotServiceRegistry(registry),
    getAgent: Id => Id === 'agent-1' ? { status: 'idle', profile: 'author', services: grants, accessVersion: 3 } : undefined,
    recordService: entry => records.push(entry), traceService: entry => trace.push(entry),
  });
  t.after(() => bridge.close());
  const { secretEnvironment } = bridge.credentialsForAgent('agent-1');
  const call = async request => (await fetch(bridge.publicUrl + '/call', {
    method: 'POST', headers: { authorization: 'Bearer ' + secretEnvironment.ANYSWARM_BRIDGE_TOKEN },
    body: JSON.stringify({ operation_id: 'logical-request', ...request }),
  })).json();
  return { call, records, trace };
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

test('an ordinary authenticated REST provider projects one business error consistently', async t => {
  let executions = 0;
  const upstream = createServer((request, response) => {
    executions += 1;
    assert.equal(request.method, 'GET');
    assert.equal(request.url, '/items');
    assert.equal(request.headers.authorization, 'Bearer private-token');
    assert.equal(request.headers['x-agent'], 'agent-1');
    response.writeHead(409, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ revision: 2 }));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const services = new ServiceRegistry();
  services.register('board', httpService({ description: 'Board', operations: { read: { description: 'Read entries' } } }, {
    url: 'http://127.0.0.1:' + upstream.address().port, token: 'private-token',
    operations: { read: (_input, context) => ({ method: 'GET', path: '/items', headers: { 'x-agent': context.caller.agentId } }) },
    mapResponse: response => ({ ok: false, error: { code: 'OUTDATED_REVISION', message: 'The Board has changed', details: response.body, retryable: true } }),
  }));
  const { call, records, trace } = await bridgeFixture(t, services, { board: ['read'] });
  const reply = await call({ service_id: 'board', operation: 'read' });
  assert.deepEqual(reply.error, { code: 'OUTDATED_REVISION', message: 'The Board has changed', details: { revision: 2 }, retryable: true });
  assert.equal(reply.meta.failureSource, 'service');
  assert.equal(reply.meta.requestOutcome, 'returned');
  assert.equal(records.at(-1).error.retryable, true);
  assert.equal(trace.at(-1).error.retryable, true);
  assert.equal(executions, 1);
});
