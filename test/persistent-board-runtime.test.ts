import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTraceReader } from '../src/trace-viewer/reader.mjs';
import { transport } from './fixtures/core-agent-service-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/core-agent-service-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createRuntime, ServiceRegistry } = await import('@luna-shi/anyswarm');
hooks.deregister();
const { boardService } = await import('../examples/services/persistent-board/index.js');

test('two Runtime Agent identities share one Board across replacement and Viewer reads its actual close export', async t => {
  transport.reset();
  const root = await mkdtemp(join(tmpdir(), 'runtime-board-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  services.register('board', boardService());
  const runtime = await createRuntime({ sandbox: {}, services,
    profiles: { member: { model: 'default', image: 'test', writable: true, tools: [], services: { board: ['publish', 'list'] } } },
    maxAgents: 2, outputDir: root });
  t.after(() => runtime.close({ timeoutMs: 1000 }));
  const first = await runtime.spawn({ profile: 'member', requestId: 'first' });
  const second = await runtime.spawn({ profile: 'member', requestId: 'second' });
  async function call(agentId: string, operation: string, payload: object, requestId: string) {
    const credentials = transport.spawns.get(agentId).credentials;
    const response = await fetch(transport.url + '/call', { method: 'POST', headers: {
      authorization: `Bearer ${credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN}`,
    }, body: JSON.stringify({ service_id: 'board', operation, operation_id: requestId, payload }) });
    return response.json();
  }
  assert.equal((await call(first.id, 'publish', { text: 'shared finding' }, 'publish-one')).ok, true);
  const listed = await call(second.id, 'list', {}, 'list-two');
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.result[0].authorId, first.id);
  await runtime.stop(first.id);
  const replacement = await runtime.spawn({ profile: 'member', requestId: 'replacement' });
  assert.equal((await call(replacement.id, 'list', {}, 'list-replacement')).result[0].text, 'shared finding');
  await runtime.services.restart({ serviceId: 'board', requestId: 'restart-board' });
  assert.equal((await call(replacement.id, 'list', {}, 'list-restarted')).result.length, 1);
  assert.equal((await runtime.close()).cleanup, 'complete');
  const reader = await createTraceReader({ root });
  const [{ id }] = await reader.listRuns();
  const summary = await reader.summary(id);
  const exported = summary.serviceStates.filter(snapshot => snapshot.serviceId === 'board' && snapshot.status === 'exported');
  assert.ok(exported.length >= 1);
  assert.equal(exported.at(-1).metadata.revision, '1');
  const publish = (await reader.events(id, { type: 'service' })).events.find(event => event.operation === 'publish');
  assert.ok(publish);
  const detail = await reader.detail(id, publish.id);
  assert.equal(detail.serviceStates.at(-1).state.entries[0].text, 'shared finding');
  assert.equal(detail.serviceStates.at(-1).metadata.presentation.tables[0].title, 'Entries');
});
