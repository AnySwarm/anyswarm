import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transport } from './fixtures/core-agent-service-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/core-agent-service-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createRuntime, ServiceRegistry } = await import('@anyswarm/anyswarm');
hooks.deregister();

async function setup(t, executor, profile, toolMode) {
  transport.reset();
  const outputDir = await mkdtemp(join(tmpdir(), 'service-access-tools-'));
  const runtime = await createRuntime({ sandbox: {}, executor, services: new ServiceRegistry(),
    profiles: { worker: { model: 'default', image: 'test', writable: false, services: {}, ...profile } },
    maxAgents: 1, outputDir,
  });
  t.after(async () => {
    assert.equal((await runtime.close()).cleanup, 'complete');
    await rm(outputDir, { recursive: true, force: true });
  });
  const agent = await runtime.spawn({ profile: 'worker', requestId: 'worker' });
  await runtime.services.register({ name: 'board', requestId: 'board', toolMode, service: {
    provider: 'in-process', interface: { description: 'Board', operations: {
      list: { description: 'Read entries', effect: 'read', idempotent: true },
    } }, create: () => ({ adapter: { invoke: () => ['committed'] } }),
  } });
  const token = transport.spawns.get(agent.id).credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN;
  const call = async body => {
    const response = await fetch(transport.url + '/call', {
      method: 'POST', headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ operation_id: 'read', ...body }),
    });
    return response.json();
  };
  return { runtime, agentId: agent.id, call, directory: () => call({ operation: 'list_services' }) };
}

test('dynamic grants reject incompatible executor modes before changing authorization or discovery', async t => {
  for (const [executor, profile, toolMode, message] of [
    ['codex', {}, 'direct', /direct\/code are unsupported/],
    ['codex', {}, 'code', /direct\/code are unsupported/],
    ['codex', { serviceToolMode: 'direct' }, 'cli', /direct\/code are unsupported/],
    ['pi', { tools: [] }, 'cli', /requires bash/],
  ]) {
    await t.test(`${executor} ${toolMode}`, async t => {
      const { runtime, agentId, directory } = await setup(t, executor, profile, toolMode);
      const accessBefore = runtime.access.get(agentId);
      const directoryBefore = await directory();
      await assert.rejects(runtime.access.grant({ agentId, serviceId: 'board', operations: ['list'], requestId: 'grant' }), error => {
        assert.equal(error.code, 'INVALID_CONTRACT');
        assert.match(error.message, message);
        return true;
      });
      assert.deepEqual(runtime.access.get(agentId), accessBefore);
      assert.deepEqual(await directory(), directoryBefore);
    });
  }
});

test('supported dynamic grants and revocations update discovery and fence old calls', async t => {
  for (const [executor, profile, toolMode] of [
    ['pi', { tools: [] }, 'direct'],
    ['pi', { tools: [] }, 'code'],
    ['pi', { tools: ['bash'] }, 'cli'],
    ['codex', {}, 'cli'],
    ['codex', { serviceToolMode: 'cli' }, 'direct'],
    ['pi', { tools: [], serviceToolMode: 'direct' }, 'cli'],
  ]) {
    await t.test(`${executor} ${toolMode} ${profile.serviceToolMode ?? 'registration default'}`, async t => {
      const { runtime, agentId, call, directory } = await setup(t, executor, profile, toolMode);
      const before = (await directory()).result;
      assert.equal(before.authorizationVersion, 0);
      assert.deepEqual(before.services, []);
      const input = { agentId, serviceId: 'board', operations: ['list'] };
      const granted = await runtime.access.grant({ ...input, requestId: 'grant' });
      assert.equal(granted.version, 1);
      const visible = (await directory()).result;
      assert.equal(visible.authorizationVersion, 1);
      assert.deepEqual(visible.services.map(service => service.id), ['board']);
      assert.notEqual(visible.directoryVersion, before.directoryVersion);
      const reply = await call({ service_id: 'board', operation: 'list', payload: {} });
      assert.equal(reply.ok, true);
      assert.deepEqual(reply.result, ['committed']);
      const revoked = await runtime.access.revoke({ ...input, requestId: 'revoke' });
      assert.equal(revoked.version, 2);
      const hidden = (await directory()).result;
      assert.equal(hidden.authorizationVersion, 2);
      assert.equal(hidden.directoryVersion, before.directoryVersion);
      assert.deepEqual(hidden.services, []);
      assert.equal((await call({ service_id: 'board', operation: 'list', payload: {} })).error.code, 'NOT_ALLOWED');
    });
  }
});
