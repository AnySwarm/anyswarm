import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transport } from './fixtures/core-input-backend.js';
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/core-input-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('@anyswarm/core');
const { default: notes } = await import('../examples/notes/project.js');
const { default: messages } = await import('../examples/messages/project.js');
hook.deregister();

for (const definition of [notes, messages]) for (const operation of ['interrupt', 'stop']) test(definition.id + ' owner steers and ' + operation + 's the active member without scheduling its next stage', { timeout: 5000 }, async t => {
  transport.reset();
  const project = await mkdtemp(join(tmpdir(), 'handoff-control-'));
  const outputRoot = await mkdtemp(join(tmpdir(), 'handoff-control-output-'));
  t.after(async () => { await rm(project, { recursive: true, force: true }); await rm(outputRoot, { recursive: true, force: true }); });
  const running = Promise.withResolvers<void>();
  transport.next = async inputId => { transport.confirm(inputId, 'started'); running.resolve(); };
  transport.onInterrupt = () => ({ status: 'interrupted', discardedInputHashes: [] });
  const session = createHarnessSession(definition, { outputRoot, configuration: {
    sandbox: {}, image: 'fixture', models: { default: { provider: 'test', model: 'test', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } },
    turnTimeoutMs: 2000, closeTimeoutMs: 1000, workTimeoutMs: 2000, cleanupTimeoutMs: 1000,
  } });
  t.after(async () => { await session.stop({ requestId: 'cleanup' }); });
  await session.start({ cwd: project, prompt: 'Read the project and hand off an observation' }, { requestId: 'start' });
  await running.promise;
  await new Promise(resolve => setImmediate(resolve));
  const agentId = transport.spawned[0].agentId;
  const descriptor = await session.describe();
  assert.equal(descriptor.agents[agentId].send.supported, true);
  assert.equal(descriptor.agents[agentId].interrupt.supported, true);
  assert.equal(descriptor.agents[agentId].stop.supported, true);
  transport.next = async inputId => { transport.confirm(inputId, 'queued'); };
  const steer = await session.agents.send(agentId, 'Focus on the parser', { requestId: 'owner-steer', mode: 'steer' });
  assert.deepEqual(await session.agents.send(agentId, 'Focus on the parser', { requestId: 'owner-steer', mode: 'steer' }), steer);
  assert.equal(transport.submissions.size, 2);
  const controlled = await session.agents[operation](agentId, { requestId: 'owner-control' });
  assert.equal(operation === 'interrupt' ? controlled.core.status : controlled.core.execution, operation === 'interrupt' ? 'interrupted' : 'stopped');
  assert.deepEqual(await session.agents[operation](agentId, { requestId: 'owner-control' }), controlled);
  assert.equal(transport.interruptCalls.length, operation === 'interrupt' ? 1 : 0);
  const result = await session.completion;
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(transport.spawned.length, 1, 'the interrupted writer does not advance to a reader stage');
  assert.equal(transport.submissions.size, 2, 'no original task is resubmitted');
});
