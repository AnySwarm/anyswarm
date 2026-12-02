import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { transport } from './fixtures/core-agent-service-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/member-policy-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('../src/core/index.js');
const { default: substrate } = await import('../examples/substrate/project.js');
const { default: leadWorker } = await import('../examples/lead-worker/project.js');
hooks.deregister();

async function until(work) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) { const value = await work(); if (value) return value; await delay(10); }
  assert.fail('Member policy did not reach the expected public state');
}

test('Substrate owner interrupt holds only its peer and owner stop never schedules that peer again', { timeout: 15000 }, async t => {
  transport.reset(); transport.collectable = true; transport.interruptCalls = [];
  const directory = await mkdtemp(join(tmpdir(), 'substrate-owner-policy-'));
  let selected;
  function accept(inputId) {
    transport.next = accept;
    const input = transport.submissions.get(inputId);
    selected ??= input.agentId;
    if (input.agentId !== selected && input.mode === 'followUp') {
      queueMicrotask(() => transport.spawns.get(input.agentId).onEvent({ type: 'settled', outcome: 'completed', output: 'sibling-progress' }));
    }
  }
  transport.next = accept;
  const session = createHarnessSession(substrate, { outputRoot: join(directory, 'runs'), configuration: {
    image: 'test', sandbox: {}, models: {}, poolSize: 3, maxRounds: 2, workTimeoutMs: 10000, turnTimeoutMs: 8000, closeTimeoutMs: 1000,
  } });
  t.after(async () => { await session.stop({ requestId: 'finish' }); await session.completion; await rm(directory, { recursive: true, force: true }); });
  await session.start({ cwd: directory, prompt: 'Run independent publication peers' }, { requestId: 'start' });
  await until(() => selected);
  await session.agents.send(selected, 'Owner steering', { mode: 'steer', requestId: 'steer-selected' });
  const interrupted = await session.agents.interrupt(selected, { requestId: 'interrupt-selected' });
  assert.equal((interrupted.core ?? interrupted).status, 'interrupted');
  assert.deepEqual(await session.agents.interrupt(selected, { requestId: 'interrupt-selected' }), interrupted);
  assert.equal(transport.interruptCalls.length, 1);
  await until(() => [...transport.submissions.values()].filter(row => row.agentId !== selected).length === 4);
  await delay(30);
  assert.equal([...transport.submissions.values()].filter(row => row.agentId === selected && row.mode === 'followUp').length, 1);
  assert.equal((await session.getState()).phase, 'running');
  await session.agents.stop(selected, { requestId: 'stop-selected' });
  const result = await session.completion;
  assert.equal(result.cleanup.status, 'complete');
  assert.equal([...transport.submissions.values()].filter(row => row.agentId === selected && row.mode === 'followUp').length, 1);
});

test('Lead Worker owner intervention preserves Board ownership and leaves unrelated members running', { timeout: 15000 }, async t => {
  transport.reset(); transport.collectable = true; transport.interruptCalls = [];
  const directory = await mkdtemp(join(tmpdir(), 'lead-owner-policy-'));
  const actors = Object.fromEntries(['lead', 'helper1', 'helper2'].map(role => [role, {
    accountId: role, username: role, token: `private-${role}`, branch: role, binding: `test:${role}`,
  }]));
  const session = createHarnessSession(leadWorker, { outputRoot: join(directory, 'runs'), configuration: {
    image: 'test', sandbox: {}, models: {}, team: 'static', workTimeoutMs: 10000, turnTimeoutMs: 8000, closeTimeoutMs: 1000,
    prepare: ({ runId }) => ({ runId, origin: 'http://192.0.2.1:12345', initialCommit: 'a'.repeat(40),
      repository: { owner: 'owner', name: 'repo' }, repositoryUrl: 'http://192.0.2.1:12345/owner/repo.git', actors }),
  } });
  t.after(async () => { await session.stop({ requestId: 'finish' }); await session.completion; await rm(directory, { recursive: true, force: true }); });
  await session.start({ cwd: directory, prompt: 'Observe targeted owner controls' }, { requestId: 'start' });
  await until(() => transport.submissions.size);
  const member = role => [...transport.spawns.values()].find(row => row.options.profile === role).agentId;
  const lead = member('lead'), helper = member('helper1');
  await session.agents.interrupt(helper, { requestId: 'interrupt-helper' });
  await session.agents.stop(member('helper2'), { requestId: 'stop-helper' });
  const state = await session.getState();
  assert.equal(state.agents.find(row => row.id === lead).status, 'running');
  assert.equal(state.business.detail.board.fenced, false);
  assert.equal(state.business.detail.board.userInterventions[helper].kind, 'interrupt');
  assert.equal(state.business.detail.board.userInterventions[member('helper2')].kind, 'stop');
});

test('Substrate owner stop cancels only the selected host cycle wait', { timeout: 15000 }, async t => {
  transport.reset(); transport.collectable = true;
  const directory = await mkdtemp(join(tmpdir(), 'substrate-owner-wait-'));
  const { runSubstrate } = await import('../examples/substrate/harness/index.js');
  const { observeProjectRuntime } = await import('../src/core/index.js');
  let selected, selectedSignal;
  function accept(inputId) {
    transport.next = accept;
    const input = transport.submissions.get(inputId);
    queueMicrotask(() => transport.spawns.get(input.agentId).onEvent({ type: 'settled', outcome: 'completed' }));
  }
  transport.next = accept;
  let observation;
  const harness = { apiVersion: 1, id: 'owner-wait', async run(context) {
    try {
      return await runSubstrate({ sandbox: {}, models: {}, image: 'test', runId: context.runId, outputDir: context.outputDir,
        question: context.input.prompt, files: context.initial.files, poolSize: 3, maxRounds: 2,
        workTimeoutMs: 10000, turnTimeoutMs: 8000, closeTimeoutMs: 1000,
        onRuntime(runtime, controls) { observation = observeProjectRuntime(runtime, context, undefined, controls); },
        onReady() { context.markRunning(); },
        beforeCycle({ peerIndex, agentId, signal }) {
          if (peerIndex !== 0) return;
          selected = agentId; selectedSignal = signal;
          return new Promise(() => {});
        },
      }, context.signal, context.runWithRuntime);
    } finally { observation?.close(); }
  } };
  const session = createHarnessSession(harness, { outputRoot: join(directory, 'runs') });
  t.after(async () => { await session.stop({ requestId: 'finish' }); await session.completion; await rm(directory, { recursive: true, force: true }); });
  await session.start({ cwd: directory, prompt: 'Stop one waiting peer' }, { requestId: 'start' });
  await until(() => selected);
  await session.agents.stop(selected, { requestId: 'stop-waiting-peer' });
  const result = await session.completion;
  assert.equal(selectedSignal.aborted, true);
  assert.equal(result.cleanup.status, 'complete');
  assert.equal([...transport.submissions.values()].filter(row => row.agentId === selected).length, 0);
  assert.equal(transport.submissions.size, 4);
});
