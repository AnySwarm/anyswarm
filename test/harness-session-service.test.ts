import { serviceFromManifest } from '../src/core/services.js';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createCoreBridge } from '../src/core/bridge.js';
import { inProcessService, ServiceRegistry, snapshotServiceRegistry } from '../src/core/services.js';
import { createHarnessSession } from '../src/harness/project-harness.js';
import { HarnessRpcClient } from '../src/harness/project-rpc-client.js';
import { runProjectRpc } from '../src/harness/project-rpc.js';
import { transport } from './fixtures/core-input-backend.js';

const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/core-input-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createRuntime } = await import('@anyswarm/core');
hook.deregister();

test('Run owner can read changing public Service state through the SDK and RPC while Service reads fail or stall', { timeout: 10_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-service-state-'));
  const outputRoot = await mkdtemp(join(tmpdir(), 'anyswarm-service-state-output-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  t.after(() => rm(outputRoot, { recursive: true, force: true }));
  const ready = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  let value = 0;
  let reads = 0;
  let exported = 0;
  let fault = '';
  const presentation = {
    summary: [{ label: 'Items', path: '/total' }],
    tables: [{ title: 'Items', path: '/items', columns: [{ label: 'Name', path: '/name' }] }],
  };
  const session = createHarnessSession({ apiVersion: 1, id: 'service-live-state', input: true, async run(context) {
    const registry = new ServiceRegistry();
    const definition = { description: 'Sample status', operations: { current: { description: 'Read the count' } } };
    registry.register('board', inProcessService(definition, { current: () => value }, {
      async readState({ signal }) {
        reads++;
        if (fault === 'error') throw new Error('Private provider credentials');
        if (fault === 'oversize') return { state: { large: 'x'.repeat(100_000) }, capturedAt: '2026-01-01T00:00:00.000Z' };
        if (fault === 'invalid') return { state: {}, capturedAt: 'now', presentation };
        if (fault === 'slow') {
          entered.resolve(signal);
          await unblock.promise;
        }
        return { state: { total: value, items: [{ name: '\u001b]52;c;payload\u0007' }], apiKey: 'private-value' },
          revision: String(value), capturedAt: '2026-01-01T00:00:00.000Z', presentation };
      },
    }));
    registry.register('export-only', { ...inProcessService(definition, { current: () => value }), create() {
      return { adapter: { invoke: () => value, exportState: () => { exported++; return value; } } };
    } });
    const runtime = await createRuntime({ sandbox: {}, profiles: { reader: { model: 'default', image: 'test', writable: false, services: {} } },
      services: registry, maxAgents: 1, outputDir: join(context.outputDir, 'runtime') });
    const unregister = context.registerAgentControls({ runtime });
    try {
      context.registerInput(payload => { value = payload; return value; });
      context.markRunning();
      ready.resolve(runtime);
      await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
      return { outcome: 'cancelled', reason: 'stopped', artifacts: [], cleanup: { status: 'complete' } };
    } finally { unregister(); await runtime.close(); }
  } }, { outputRoot });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const transport = Object.assign(new EventEmitter(), { stdin, stdout });
  const client = new HarnessRpcClient(transport, { timeoutMs: 3000 });
  const serving = runProjectRpc(session, stdin, async record => { stdout.write(JSON.stringify(record) + '\n'); }, cwd);
  await client.ready;
  await client.start({ cwd, prompt: 'work' }, { requestId: 'start' });
  try {
    const runtime = await Promise.race([ready.promise, client.completion.then(result => {
      throw new Error('Harness finished before readiness: ' + JSON.stringify(result.failure));
    })]);
    assert.deepEqual(await client.services.list(), [
      { runtimeId: runtime.id, name: 'board', supported: true },
      { runtimeId: runtime.id, name: 'export-only', supported: false },
      { runtimeId: runtime.id, name: 'agent', supported: false },
    ]);
    assert.deepEqual(runtime.services.get('board').manifest.capabilities.map(({ operation }) => operation), ['current']);
    assert.equal((await client.services.read(runtime.id, 'export-only')).status, 'unsupported');
    assert.equal((await client.services.read('other-runtime', 'board')).status, 'unavailable');
    assert.equal(exported, 0);
    const initial = await runtime.services.readState('board');
    assert.equal(initial.status, 'available');
    assert.equal(initial.state.total, 0);
    assert.equal(initial.state.apiKey, '[redacted]');
    assert.deepEqual(initial.presentation, presentation);
    for (const revision of [1, 2]) {
      await client.input(revision, { requestId: 'input-' + revision });
      const observed = await client.services.read(runtime.id, 'board');
      assert.equal(observed.status, 'available');
      assert.equal(observed.revision, String(revision));
      assert.equal(observed.state.total, revision);
    }
    fault = 'error';
    const failed = await client.services.read(runtime.id, 'board');
    assert.deepEqual(failed, { status: 'error', reason: 'Service state read failed', capturedAt: initial.capturedAt });
    for (const mode of ['oversize', 'invalid']) {
      fault = mode;
      assert.equal((await client.services.read(runtime.id, 'board')).status, 'error');
    }
    fault = 'slow';
    const pending = client.services.read(runtime.id, 'board');
    const signal = await entered.promise;
    await client.input(3, { requestId: 'control-during-read' });
    assert.equal(value, 3);
    assert.equal(signal.aborted, false);
    assert.equal((await pending).status, 'timeout');
    const attempts = reads;
    assert.equal((await client.services.read(runtime.id, 'board')).status, 'timeout');
    assert.equal(reads, attempts);
    assert.equal(signal.aborted, true);
    fault = '';
    unblock.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await client.services.read(runtime.id, 'board')).revision, '3');
    await runtime.services.retire({ serviceId: 'board', requestId: 'retire-board' });
    assert.deepEqual(await client.services.read(runtime.id, 'board'), {
      status: 'unavailable', reason: 'Service is not ready', capturedAt: initial.capturedAt,
    });
  } finally {
    unblock.resolve();
    await session.stop({ requestId: 'stop' });
    await serving;
    stdin.destroy();
    stdout.destroy();
    transport.emit('close');
  }
  assert.equal((await session.services.list()).length, 0);
  assert.equal(exported, 1);
});

test('an authenticated Service question binds its real caller and ends when authority is revoked', { timeout: 5000 }, async t => {
  transport.reset();
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-question-project-'));
  const outputRoot = await mkdtemp(join(tmpdir(), 'anyswarm-question-output-'));
  t.after(async () => { await rm(cwd, { recursive: true, force: true }); await rm(outputRoot, { recursive: true, force: true }); });
  const ready = Promise.withResolvers<{ url: string; token: string; agentId: string; revoke(): void }>();
  const session = createHarnessSession({ apiVersion: 1, id: 'service-questions', questions: true, async run(context) {
    const runtime = await createRuntime({ sandbox: {}, profiles: { writer: { model: 'default', image: 'test', writable: true, services: {} } }, services: new ServiceRegistry(), maxAgents: 1, outputDir: join(context.outputDir, 'runtime') });
    const unregister = context.registerAgentControls({ runtime });
    let bridge: Awaited<ReturnType<typeof createCoreBridge>> | undefined;
    try {
      const agent = await runtime.spawn({ profile: 'writer', requestId: 'writer' });
      let authorized = true;
      const services = new ServiceRegistry();
      services.register(...serviceFromManifest({ manifest: {
        id: 'questions', title: 'Questions', purpose: 'Ask a business question', provider_version: '1', contract_version: '2', endpoint: { transport: 'in-process' },
        capabilities: [{ name: 'ask', operation: 'ask', description: 'Ask', side_effect: 'read', idempotent: true, timeout_ms: 2000,
          help: { when: 'Need a decision' }, errors: [{ code: 'QUESTION_CANCELLED', retryable: false }],
          input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } }, additionalProperties: false },
          output_schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } }],
      }, adapter: { async invoke(request) {
        request.assertAuthorized();
        const answer = await context.askUser({ requestId: request.envelope.operation_id, kind: 'text', text: (request.input as { text: string }).text, agentId: request.caller.agentId }, {
          id: request.envelope.operation_id, agentId: request.caller.agentId, signal: request.signal, assertAuthorized: request.assertAuthorized,
        });
        request.assertAuthorized();
        return { answer: answer as string };
      } } }));
      bridge = await createCoreBridge({ runtimeId: runtime.id, configuration: { host: '127.0.0.1', publicUrl: 'http://127.0.0.1:{port}' }, registrations: snapshotServiceRegistry(services),
        getAgent(id) { return id === agent.id ? { ...agent, services: authorized ? { questions: ['ask'] } : {} } : undefined; } });
      context.markRunning();
      ready.resolve({ url: bridge.publicUrl, token: bridge.credentialsForAgent(agent.id).secretEnvironment.ANYSWARM_BRIDGE_TOKEN, agentId: agent.id, revoke() { authorized = false; } });
      await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
      return { outcome: 'cancelled', reason: 'stopped', artifacts: [], cleanup: { status: 'complete' } };
    } finally { await bridge?.close(); await runtime.close(); unregister(); }
  } }, { outputRoot, clientCapabilities: { questions: true } });
  await session.start({ cwd, prompt: 'work' }, { requestId: 'start' });
  const connection = await ready.promise;
  const call = async (id: string, payload: unknown) => (await fetch(connection.url + '/call', { method: 'POST', headers: { authorization: 'Bearer ' + connection.token }, body: JSON.stringify({ service_id: 'questions', operation: 'ask', operation_id: id, payload }) })).json();
  const created = Promise.withResolvers<void>();
  const unsubscribe = session.onEvent(event => { if (event.type === 'question' && event.question.status === 'pending') created.resolve(); });
  try {
    const forged = await call('forged', { text: 'Ask', agentId: 'another-agent' });
    assert.equal(forged.ok, false);
    assert.equal((await session.getState()).questions.length, 0);
    const pending = call('actual-call', { text: 'Choose a value' });
    await created.promise;
    const question = (await session.getState()).questions[0];
    assert.equal(question.agentId, connection.agentId);
    assert.equal(question.sourceId, 'actual-call');
    connection.revoke();
    const reply = await pending;
    assert.equal(reply.ok, false);
    assert.equal((await session.getState()).questions[0].status, 'cancelled');
    await assert.rejects(session.respond(question.questionId, 'late', { requestId: 'late' }), { code: 'QUESTION_CLOSED' });
  } finally { unsubscribe(); await session.stop({ requestId: 'stop' }); await session.completion; }
});
