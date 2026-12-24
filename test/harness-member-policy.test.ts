import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { transport } from './fixtures/core-agent-service-backend.js';
import { backendHooks } from './fixtures/member-policy-backend.js';
import { decodeFileSeed, partialDigest } from '../src/core/files/core-file-seed.js';
import type { ResearchConfiguration } from '../use-cases/autoresearch/config.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/member-policy-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('../src/core/index.js');
const { default: substrate } = await import('../use-cases/substrate/project.js');
const { default: leadWorker } = await import('../use-cases/lead-worker/project.js');
const { default: autoResearch } = await import('../use-cases/autoresearch/project.js');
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
  const { runSubstrate } = await import('../use-cases/substrate/harness/index.js');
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

async function researchSession(t: TestContext, options: Partial<ResearchConfiguration> = {}) {
  transport.reset();
  transport.collectable = true;
  const directory = await mkdtemp(join(tmpdir(), 'research-failure-'));
  transport.onSnapshot = (_agentId, { requestId, paths }) => {
    const files = { [paths[0]]: { data: 'candidate patch', encoding: 'utf8' } };
    return { requestId, version: 1, scope: 'partial', files, digest: partialDigest(decodeFileSeed(files).digest) };
  };
  const unexpected = () => assert.fail('An evaluation was started after research had been fenced');
  const session = createHarnessSession(autoResearch, { outputRoot: join(directory, 'runs'), configuration: {
    image: 'test', sandbox: {}, connection: {}, executor: 'pi',
    model: { provider: 'fixture', model: 'test', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } },
    goal: 'Prove bounded failure and cleanup', direction: 'max',
    budget: { workers: 2, workMs: 10_000, maxEvaluations: 1 },
    evaluationTimeoutMs: 1000, closeTimeoutMs: 1000,
    evaluator: { train: unexpected, final: unexpected }, ...options,
  } });
  t.after(async () => {
    await session.stop({ requestId: 'test-cleanup' });
    await session.completion;
    delete backendHooks.open;
    delete backendHooks.close;
    delete backendHooks.destroy;
    await rm(directory, { recursive: true, force: true });
  });
  await session.start({ cwd: directory, prompt: 'Test the public Harness result' }, { requestId: 'start' });
  return session;
}

async function submitResearchCandidate() {
  await until(() => transport.submissions.size === 2);
  const agent = [...transport.spawns.values()].find(spawn => spawn.options.profile === 'peer-1');
  const response = await fetch(transport.url + '/call', {
    method: 'POST', headers: { authorization: 'Bearer ' + agent.credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN },
    body: JSON.stringify({ service_id: 'research', operation: 'submit', operation_id: 'candidate', payload: { summary: 'Observed evidence' } }),
  });
  assert.equal((await response.json()).result?.candidate, 'candidate-1');
}

test('AutoResearch preserves the Core initialization rollback receipt and closes the judge', async t => {
  backendHooks.open = () => { throw new Error('Fixture backend could not open'); };
  let judgeClosed = false;
  const session = await researchSession(t, {
    evaluator: {
      async train() { assert.fail('No train without a Runtime'); },
      async final() { assert.fail('No final without a Runtime'); },
      async close() { judgeClosed = true; return 'complete'; },
    },
  });
  const result = await session.completion;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'research-error');
  assert.equal(result.acceptance.status, 'unverified');
  assert.equal(judgeClosed, true);
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.result.cleanup.runtime, 'complete');
  const runtime = JSON.parse(await readFile(result.result.cleanup.runtimeReceipt, 'utf8'));
  assert.equal(runtime.runtimeId, result.result.runtimeId);
  assert.equal(runtime.status, 'initialization-failed');
  assert.equal(runtime.cleanup, 'complete');
  assert.match(JSON.stringify(result.result.cleanup.runtimeInitializationDetails), /Fixture backend could not open/);
});

test('AutoResearch cleans a started peer after a sibling fails and retains pending cleanup', async t => {
  const destroyed = new Set<string>();
  backendHooks.destroy = agentId => { destroyed.add(agentId); };
  backendHooks.close = () => { throw new Error('Fixture backend still closing'); };
  const session = await researchSession(t, {
    evaluator: {
      async train() { assert.fail('No train with a partial team'); },
      async final() { assert.fail('No final with a partial team'); },
      async close() { return 'pending'; },
    },
    validateStarter: async () => {
      transport.onSpawn = spawn => { if (spawn.options.profile === 'peer-2') throw new Error('Fixture peer failed to start'); };
    },
  });
  const result = await session.completion;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.acceptance.status, 'unverified');
  assert.match(result.result.error, /Only 1 of 2 research peers started/);
  assert.equal(result.result.timing.workStartedAt, null);
  assert.equal(transport.submissions.size, 0);
  assert.ok(destroyed.has(result.result.peers[0].agentId));
  assert.equal(result.cleanup.status, 'pending');
  assert.equal(result.result.cleanup.judge, 'pending');
  assert.equal(result.result.cleanup.runtime, 'pending');
  assert.ok(result.result.cleanup.runtimePending.some(item => item.kind === 'backend' && item.action === 'close'));
});

test('AutoResearch reports no legal candidate when its official train rejects the submission', async t => {
  let finalCalls = 0;
  const session = await researchSession(t, { evaluator: {
    async train(_bytes, _signal, admit) { admit(0); return { valid: false, score: 0, feedback: null }; },
    async final() { finalCalls++; return { status: 'unknown', score: null, meetsObjective: null }; },
  } });
  await submitResearchCandidate();
  for (const spawn of transport.spawns.values()) spawn.onEvent({ type: 'settled', outcome: 'completed' });
  const result = await session.completion;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'no-valid-candidate');
  assert.equal(result.result.selected, null);
  assert.equal(result.acceptance.status, 'unverified');
  assert.equal(finalCalls, 0);
  assert.equal(result.cleanup.status, 'complete');
});

test('AutoResearch reports the model cap when peers continue after the train budget', async t => {
  let runDirectory: string | undefined;
  const session = await researchSession(t, {
    budget: { workers: 2, workMs: 10_000, maxEvaluations: 1, maxModelRequests: 2 },
    continueAfterTrainBudget: true,
    evaluator: {
      async start(outputDir) { runDirectory = outputDir; },
      async train(_bytes, _signal, admit) { admit(0); return { valid: true, score: 1, feedback: null }; },
      async final() { return { status: 'valid', score: 1, meetsObjective: null, evidence: null }; },
    },
  });
  await submitResearchCandidate();
  assert.ok(runDirectory);
  const directories = await readdir(runDirectory, { withFileTypes: true });
  const runtime = directories.find(entry => entry.isDirectory() && /^[0-9a-f-]{36}$/.test(entry.name));
  assert.ok(runtime);
  const trace = join(runDirectory, runtime.name, 'model-trace');
  for (const agentId of transport.spawns.keys()) {
    const attempt = join(trace, agentId);
    await mkdir(attempt, { recursive: true });
    await writeFile(join(attempt, 'request.json'), JSON.stringify({ agentId }));
  }
  for (const spawn of transport.spawns.values()) spawn.onEvent({ type: 'settled', outcome: 'failed' });
  const result = await session.completion;
  assert.equal(result.outcome, 'completed');
  assert.equal(result.result.searchEnd, 'model-request-budget');
  const journal = await readFile(join(result.result.traceDirectory, 'research-events.jsonl'), 'utf8');
  const stopped = journal.trim().split('\n').map(line => JSON.parse(line)).find(event => event.operation === 'research.stopped');
  assert.equal(stopped?.detail, 'model-request-budget');
});

for (const stopped of [false, true]) {
  test(stopped ? 'AutoResearch stops while an admitted evaluator ignores cancellation' : 'AutoResearch fences an unknown train after timeout', async t => {
    const admitted = Promise.withResolvers<AbortSignal>();
    let finalCalls = 0;
    let trainCalls = 0;
    const session = await researchSession(t, {
      evaluationTimeoutMs: stopped ? 1000 : 200,
      evaluator: {
        async train(_bytes, signal, admit) {
          trainCalls++;
          admit(0);
          admitted.resolve(signal);
          return new Promise(() => {});
        },
        async final() { finalCalls++; return { status: 'unknown', score: null, meetsObjective: null }; },
        async close() { return 'pending'; },
      },
    });
    await submitResearchCandidate();
    const signal = await admitted.promise;
    if (stopped) await session.stop({ requestId: 'user-stops' });
    const result = await session.completion;
    assert.equal(signal.aborted, true);
    assert.equal(result.outcome, stopped ? 'cancelled' : 'failed');
    assert.equal(result.reason, stopped ? 'stopped' : 'train-outcome-unknown');
    assert.equal(result.result.searchEnd, 'train-outcome-unknown');
    assert.equal(result.result.selected, null);
    assert.equal(result.acceptance.status, 'unverified');
    assert.equal(trainCalls, 1);
    assert.equal(finalCalls, 0);
    assert.equal(result.result.cleanup.runtime, 'complete');
    assert.equal(result.result.cleanup.judge, 'pending');
  });
}

for (const verdict of [null, { status: 'valid', score: -1, meetsObjective: false, evidence: null }] as const) {
  test(verdict ? 'AutoResearch reports a valid final that misses the objective' : 'AutoResearch retains the selected patch when final throws', async t => {
    let finalCalls = 0;
    const session = await researchSession(t, {
      targetScore: 0,
      evaluator: {
        async train(_bytes, _signal, admit) { admit(0); return { valid: true, score: 0, feedback: null }; },
        async final(bytes) {
          finalCalls++;
          assert.equal(bytes.toString(), 'candidate patch');
          if (!verdict) throw new Error('Judge unavailable');
          return verdict;
        },
      },
    });
    await submitResearchCandidate();
    const result = await session.completion;
    assert.equal(result.outcome, 'failed');
    assert.equal(result.reason, verdict ? 'objective-unmet' : 'final-error');
    assert.equal(result.acceptance.status, verdict ? 'rejected' : 'unverified');
    assert.equal(finalCalls, 1);
    assert.equal(result.result.selected.id, 'candidate-1');
    assert.deepEqual(result.result.final, verdict);
    assert.equal(result.artifacts[0].sha256, result.result.selected.sha256);
    assert.equal(result.cleanup.status, 'complete');
  });
}
