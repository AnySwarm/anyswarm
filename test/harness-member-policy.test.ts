import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { transport } from './fixtures/core-agent-service-backend.js';
import { decodeFileSeed, partialDigest } from '../src/core/files/core-file-seed.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/member-policy-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('../src/core/index.js');
const { default: substrate } = await import('../examples/substrate/project.js');
const { default: leadWorker } = await import('../examples/lead-worker/project.js');
const { default: autoResearch } = await import('../examples/autoresearch/project.js');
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


test('AutoResearch owner controls one peer without cancelling the team’s accepted train queue', { timeout: 15000 }, async t => {
  transport.reset();
  transport.collectable = true;
  transport.interruptCalls = [];
  const directory = await mkdtemp(join(tmpdir(), 'research-member-'));
  const firstTrain = Promise.withResolvers<void>();
  const trained: string[] = [];
  let patch = 'first candidate';
  transport.onSnapshot = (_agentId, { requestId, paths }) => {
    const files = { [paths[0]]: { data: patch, encoding: 'utf8' } };
    return { requestId, version: 1, scope: 'partial', files, digest: partialDigest(decodeFileSeed(files).digest) };
  };
  const session = createHarnessSession(autoResearch, { outputRoot: join(directory, 'runs'), configuration: {
    image: 'test', sandbox: {}, connection: {}, executor: 'pi',
    model: { provider: 'kimi_proxy', model: 'k3', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } },
    goal: 'Research independently', direction: 'max', targetScore: 2,
    budget: { workers: 2, workMs: 10_000, maxEvaluations: 3 },
    evaluationTimeoutMs: 7000, closeTimeoutMs: 1000,
    evaluator: {
      async train(bytes: Buffer, _signal: AbortSignal, admitted: (id: number) => void) {
        trained.push(bytes.toString());
        const id = trained.length;
        admitted(id);
        if (id === 1) await firstTrain.promise;
        return { valid: true, score: id, feedback: {} };
      },
      async final(bytes: Buffer) { return { status: 'valid', score: 2, meetsObjective: true, evidence: { patch: bytes.toString() } }; },
    },
  } });
  t.after(async () => {
    firstTrain.resolve();
    await session.stop({ requestId: 'finish-research' });
    await session.completion;
    await rm(directory, { recursive: true, force: true });
  });
  await session.start({ cwd: directory, prompt: 'Use a flat team' }, { requestId: 'start-research' });
  const member = profile => [...transport.spawns.values()].find(row => row.options.profile === profile)?.agentId;
  const turns = agent => [...transport.submissions.values()].filter(row => row.agentId === agent && row.mode === 'followUp').length;
  const first = await Promise.race([until(() => member('peer-1')), session.completion.then(result => {
    throw new Error('Run ended before a peer started: ' + JSON.stringify(result.result ?? result.failure));
  })]);
  const second = await until(() => member('peer-2'));
  await until(() => turns(first) === 1 && turns(second) === 1);

  const steer = await session.agents.send(first, 'Use the original baseline', { mode: 'steer', requestId: 'steer-research' });
  assert.equal(steer.status, 'accepted');
  assert.ok([...transport.submissions.values()].some(row => row.agentId === first && row.mode === 'steer' && row.input === 'Use the original baseline'));
  const interruption = await session.agents.interrupt(second, { requestId: 'interrupt-research' });
  assert.equal(interruption.status, 'interrupted');
  await until(() => turns(second) === 2);
  assert.equal(transport.interruptCalls.length, 1);
  assert.equal(turns(first), 1);

  async function submit(id: string) {
    const token = transport.spawns.get(first).credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN;
    const response = await fetch(transport.url + '/call', {
      method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ service_id: 'research', operation: 'submit', operation_id: id, payload: { summary: patch } }),
    });
    return response.json();
  }
  const submission = (await submit('submit-first')).result;
  assert.equal(submission?.candidate, 'candidate-1');
  const reviewNotices = () => [...transport.submissions.values()].filter(row => row.input?.startsWith('A peer submitted '));
  await until(() => reviewNotices().length === 1);
  assert.equal(reviewNotices()[0].agentId, second);
  assert.equal(reviewNotices()[0].mode, 'steer');
  assert.match(reviewNotices()[0].input, new RegExp(submission.sha256));
  await until(() => trained.length === 1);
  patch = 'queued candidate';
  assert.equal((await submit('submit-second')).result?.candidate, 'candidate-2');
  const stop = await session.agents.stop(first, { requestId: 'stop-research' });
  assert.equal(stop.core?.cleanup, 'complete');
  const state = await session.getState();
  assert.equal(state.phase, 'running');
  assert.equal(state.agents.find(row => row.id === second).status, 'running');
  assert.match(state.business.summary, /train 2\/3/);
  assert.deepEqual(trained, ['first candidate']);

  firstTrain.resolve();
  const result = await session.completion;
  assert.equal(result.outcome, 'completed');
  assert.equal(result.cleanup.status, 'complete');
  assert.deepEqual(trained, ['first candidate', 'queued candidate']);
  assert.equal(turns(first), 1);
  assert.deepEqual(result.result.final.evidence, { patch: 'queued candidate' });
  assert.equal(reviewNotices().length, 1);
});
