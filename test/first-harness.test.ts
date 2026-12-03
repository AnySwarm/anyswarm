import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { controls, transport } from './fixtures/first-harness-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/first-harness-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('@anyswarm/core');
const { default: firstHarness } = await import('../examples/first-harness/harness.js');
hooks.deregister();

const model = { provider: 'openai', model: 'gpt-5-mini', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } };

async function runHandoff(t, options = {}) {
  transport.reset(); controls.reset(); transport.collectable = true;
  const directory = await mkdtemp(join(tmpdir(), 'first-harness-'));
  const events = [];
  let reference;
  let bridgeFailure;
  let session;
  t.after(async () => {
    await session?.stop({ requestId: 'test-cleanup' });
    await session?.completion;
    await rm(directory, { recursive: true, force: true });
  });
  const call = async (agentId, operation, payload, operationId) => {
    const credentials = transport.spawns.get(agentId).credentials;
    const response = await fetch(`${transport.url}/call`, { method: 'POST',
      headers: { authorization: `Bearer ${credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN}` },
      body: JSON.stringify({ service_id: 'handoff', operation, payload, operation_id: operationId }) });
    return response.json();
  };
  const advance = async inputId => {
    transport.next = advance;
    const { agentId, input } = transport.submissions.get(inputId);
    const spawn = transport.spawns.get(agentId);
    try {
      if (spawn.options.profile === 'publisher') {
        const file = spawn.options.files['release-data.txt'];
        reference = Buffer.from(file.data, file.encoding).toString('utf8').trim();
        assert.match(reference, /^[a-f0-9]{12}$/);
        assert.equal((await call(agentId, 'take', {}, 'publisher-denied')).error.code, 'NOT_ALLOWED');
        const invalid = await call(agentId, 'publish', { reference: 123, question: 'Which channel?' }, 'invalid-reference');
        assert.equal(invalid.error.code, 'SERVICE_INPUT_INVALID');
        const published = await call(agentId, 'publish', { reference, question: 'Which channel?' }, 'publish-release');
        assert.equal(published.ok, true, JSON.stringify(published));
        assert.equal(published.result.reference, reference);
      } else {
        assert.equal(spawn.options.profile, 'writer');
        assert.equal(spawn.options.files['release-data.txt'], undefined);
        assert.equal((await call(agentId, 'publish', { reference, question: 'Which channel?' }, 'writer-denied')).error.code, 'NOT_ALLOWED');
        const taken = await call(agentId, 'take', {}, 'take-release');
        assert.equal(taken.ok, true, JSON.stringify(taken));
        assert.equal(taken.result.reference, reference);
        const channel = input.match(/^The user chose channel ([a-z][a-z0-9-]*)\./)?.[1];
        assert.ok(channel, input);
        controls.files.set(agentId, Buffer.from(`reference=${taken.result.reference}\nchannel=${channel}\n`));
      }
    } catch (error) { bridgeFailure ??= error; }
    spawn.onEvent({ type: 'settled', outcome: 'completed' });
  };
  transport.next = advance;
  options.prepare?.(controls);
  // Inject initialization failure at the owned factory seam: a provider claim
  // failure occurs before ownership and is correctly only INVALID_CONTRACT.
  const harness = options.factoryFailure ? { ...firstHarness, run(context) {
    return firstHarness.run({ ...context, runWithRuntime(parameters) {
      return context.runWithRuntime({ ...parameters, createRuntime() { throw options.factoryFailure; } });
    } });
  } } : firstHarness;
  session = createHarnessSession(harness, {
    outputRoot: join(directory, 'runs'), clientCapabilities: { questions: options.questions ?? false },
    configuration: { sandbox: {}, connection: {}, executor: 'pi', image: 'test', model: 'default', models: { default: model },
      ...options.configuration },
  });
  session.onEvent(async event => {
    events.push(event);
    if (event.type === 'question' && event.question.status === 'pending') {
      if (options.cancel) await session.stop({ requestId: 'cancel-question' });
      else await session.respond(event.question.questionId, options.answer ?? 'answered', { requestId: 'answer' });
    }
  }, { onError(error) { bridgeFailure ??= error; } });
  await session.start({ cwd: directory, prompt: 'Prepare a release handoff.' }, { requestId: 'start' });
  const result = await session.completion;
  assert.ifError(bridgeFailure);
  return { result, events, reference };
}

test('first Harness defaults to a question-free handoff and verifies authenticated, exported bytes', async t => {
  const { result, events, reference } = await runHandoff(t);
  assert.equal(events.some(event => event.type === 'question'), false);
  assert.deepEqual(result.questions, []);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.acceptance.status, 'verified');
  assert.equal(result.export.status, 'complete');
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.result.handoff.channel, 'preview');
  assert.notEqual(result.result.handoff.author, result.result.handoff.read.reader);
  assert.equal(result.result.handoff.publishRequestId, 'publish-release');
  assert.equal(result.result.handoff.read.requestId, 'take-release');
  const bytes = await readFile(result.acceptance.file);
  assert.deepEqual(bytes, Buffer.from(`reference=${reference}\nchannel=preview\n`));
  assert.equal(result.acceptance.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.export.receipt.agentId, result.result.handoff.read.reader);
  assert.equal(result.cleanup.receipt.agents.length, 2);
  assert.equal(controls.destroyed.length, 2);
});

test('first Harness accepts an explicit foreground channel and an explicit SDK question client', async t => {
  const preset = await runHandoff(t, { configuration: { channel: 'release-candidate' } });
  assert.equal(preset.result.result.handoff.channel, 'release-candidate');
  assert.deepEqual(preset.result.questions, []);
  const asked = await runHandoff(t, { questions: true, answer: 'stable', configuration: { channel: 'unused-preset' } });
  assert.equal(asked.result.outcome, 'completed');
  assert.equal(asked.result.result.handoff.channel, 'stable');
  assert.equal(asked.result.questions.length, 1);
  assert.equal(asked.result.questions[0].answer, 'stable');
  assert.equal(asked.result.questions[0].agentId, asked.result.result.handoff.author);
});

test('first Harness distinguishes sandbox and exported byte failures from cleanup', async t => {
  for (const [setting, code] of [['snapshotBytes', 'DELIVERY_BYTES_MISMATCH'], ['exportBytes', 'EXPORTED_BYTES_MISMATCH']]) {
    const { result } = await runHandoff(t, { prepare(control) { control[setting] = Buffer.from('incorrect delivery\n'); } });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.reason, code);
    assert.equal(result.acceptance.status, 'unverified');
    assert.equal(result.cleanup.status, 'complete');
    assert.equal(result.result.cleanupFailure, null);
    assert.equal(result.export.status, 'complete');
    assert.equal(controls.destroyed.length, 2);
    if (setting === 'snapshotBytes') assert.equal(result.result.businessFailure.code, code);
    else assert.equal(result.result.verificationFailure.code, code);
  }
});

test('first Harness preserves required export pending and the original resource identities', async t => {
  const { result } = await runHandoff(t, { prepare(control) {
    control.collectFailure = Object.assign(new Error('Required export is temporarily unavailable'), { code: 'EXPORT_UNAVAILABLE', retryable: true });
  } });
  assert.equal(result.outcome, 'completed');
  assert.equal(result.acceptance.status, 'unverified');
  assert.equal(result.export.status, 'pending');
  assert.equal(result.cleanup.status, 'pending');
  assert.equal(result.result.verificationFailure, null);
  const pending = result.cleanup.pending.find(resource => resource.action === 'collect-artifacts');
  assert.equal(pending.id, result.result.handoff.read.reader);
  assert.equal(pending.sandboxId, `fixture-${pending.id}`);
  assert.equal(pending.providerId, 'first-harness-provider');
  assert.equal(pending.resourceKey, `first-harness/${pending.id}`);
  assert.deepEqual(result.cleanup.pending, result.cleanup.receipt.pending);
  assert.equal(result.export.receipt.pending.sandboxId, pending.sandboxId);
  assert.equal(controls.destroyed.includes(pending.id), false);
});

test('first Harness keeps Runtime factory cleanup evidence before any Agent exists', async t => {
  const pending = [{ kind: 'backend', id: 'startup-owner', action: 'close', providerId: 'original-provider', resourceKey: 'original-owner' }];
  const receipt = { cleanup: 'pending', agents: [], pending };
  const { result } = await runHandoff(t, {
    factoryFailure: Object.assign(new Error('Startup failed with resources still owned'), {
      code: 'STARTUP_FAILED', runtimeId: 'first-factory-failure', cleanup: 'pending', receipt,
    }),
  });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'STARTUP_FAILED');
  assert.equal(result.result.runtimeId, 'first-factory-failure');
  assert.equal(result.cleanup.status, 'pending');
  assert.deepEqual(result.cleanup.receipt, receipt);
  assert.deepEqual(result.cleanup.pending, pending);
  assert.equal(transport.spawns.size, 0);
});

test('first Harness cancellation closes the publisher and does not create a writer', async t => {
  const { result } = await runHandoff(t, { questions: true, cancel: true });
  assert.equal(result.outcome, 'cancelled');
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.acceptance.status, 'unverified');
  assert.equal(transport.spawns.size, 1);
  assert.equal(controls.destroyed.length, 1);
});

test('first Harness rejects invalid channels and incompatible explicit protocols before Runtime allocation', async t => {
  for (const configuration of [
    { channel: 'invalid channel' },
    { models: undefined },
    { models: null },
    { models: { default: { ...model, protocol: null } } },
    { models: { default: { ...model, protocol: 'unsupported' } } },
    { executor: 'codex', models: { default: { ...model, protocol: 'chat-completions' } } },
  ]) {
    const { result } = await runHandoff(t, { configuration });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.reason, 'INVALID_RUN_CONFIGURATION');
    assert.equal(transport.spawns.size, 0);
  }
});
