import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FindingsBoard, verifySourceReference } from '../examples/parallel-swarm/board.js';
import { reportReads, transport } from './fixtures/parallel-swarm-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/parallel-swarm-backend.js', import.meta.url).href, shortCircuit: true };
  }
  if (specifier === 'node:fs/promises' && context.parentURL?.endsWith('/examples/parallel-swarm/report.js')) {
    return { url: new URL('./fixtures/parallel-swarm-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createHarnessSession } = await import('@anyswarm/core');
const { default: harness } = await import('../examples/parallel-swarm/harness.js');
const { checkReportExport } = await import('../examples/parallel-swarm/report.js');
hooks.deregister();

const source = 'export const enabled = true;\nexport function start() { return enabled; }\n';
const input = { 'src/main.ts': { encoding: 'utf8', data: source } };
const evidence = [{ path: 'src/main.ts', startLine: 1, endLine: 1, excerpt: 'export const enabled = true;' }];
const publish = (board, author, cites = []) => board.publish(author, 'Entry behavior', 'The source exports an enabled flag.', evidence, cites);

test('Board references are checked against captured UTF-8 text and bounded relative locations', () => {
  assert.deepEqual(verifySourceReference(input, evidence[0]), evidence[0]);
  const crlf = { 'src/main.ts': { encoding: 'base64', data: Buffer.from(source.replaceAll('\n', '\r\n')).toString('base64') } };
  assert.equal(verifySourceReference(crlf, { ...evidence[0], endLine: 2, excerpt: source.trimEnd().replaceAll('\n', '\r\n') }).excerpt, source.trimEnd());
  const invalid = [
    { path: '/src/main.ts' }, { path: '../src/main.ts' }, { path: 'src/../src/main.ts' },
    { path: 'src\\main.ts' }, { path: 'C:/src/main.ts' }, { path: 'missing.ts' },
    { path: '__proto__' }, { startLine: 0 }, { startLine: 1.5 }, { endLine: 3 },
    { endLine: 41 }, { startLine: 2, endLine: 1 }, { excerpt: 'invented source' },
    { excerpt: ' '.repeat(4097) }, { excerpt: evidence[0].excerpt + '\n' },
  ];
  for (const change of invalid) assert.throws(() => verifySourceReference(input, { ...evidence[0], ...change }), { code: 'INVALID_EVIDENCE' });
  assert.throws(() => verifySourceReference({ 'src/main.ts': { encoding: 'base64', data: '/w==' } }, evidence[0]), { code: 'INVALID_EVIDENCE' });
});

test('Board requires every first-round contributor and a fresh cross-author review from each researcher', () => {
  const board = new FindingsBoard(input);
  board.beginResearch(['a', 'b', 'c']);
  publish(board, 'a'); publish(board, 'a'); publish(board, 'b');
  assert.throws(() => board.beginReview(), { code: 'RESEARCH_INCOMPLETE' });
  publish(board, 'c');
  board.beginReview();
  assert.throws(() => publish(board, 'a'), { code: 'REVIEW_REQUIRED' });
  assert.throws(() => publish(board, 'a', [1]), { code: 'REVIEW_REQUIRED' });
  assert.throws(() => publish(board, 'a', [999]), { code: 'NOT_FOUND' });
  publish(board, 'a', [3]); publish(board, 'b', [1]);
  assert.throws(() => board.finishReview(), { code: 'REVIEW_INCOMPLETE' });
  publish(board, 'c', [1]); board.finishReview();
  assert.throws(() => publish(board, 'a', [3]), { code: 'BOARD_CLOSED' });
  assert.deepEqual(board.contributions().map(({ research, review }) => [research, review]), [[2, 1], [1, 1], [1, 1]]);
});

test('Board rejects unregistered authors and failed evidence without changing state; published views are detached', () => {
  const board = new FindingsBoard(input);
  board.beginResearch(['a', 'b']);
  assert.throws(() => publish(board, 'forged'), { code: 'NOT_RESEARCHER' });
  assert.throws(() => board.publish('a', 'x', 'y', [{ ...evidence[0], excerpt: 'forged' }]), { code: 'INVALID_EVIDENCE' });
  assert.equal(board.search().length, 0);
  const entry = publish(board, 'a');
  entry.authorId = 'b'; entry.evidence[0].excerpt = 'mutated';
  const exported = board.exportState(); exported.entries.length = 0;
  assert.equal(board.search()[0].authorId, 'a');
  assert.equal(board.search()[0].evidence[0].excerpt, evidence[0].excerpt);
});

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'parallel-swarm-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('report export separates confirmed invalid bytes from pending collection and unrelated cleanup', async t => {
  const root = await directory(t), files = join(root, 'artifacts', 'files');
  await mkdir(files, { recursive: true });
  const receipt = { cleanup: 'complete', pending: [], agents: [{ agentId: 'synth', execution: 'stopped', cleanup: 'complete', artifacts: [files] }] };
  const path = join(files, 'report.md');
  assert.equal((await checkReportExport(receipt, 'synth', {})).reason, 'REPORT_UNREADABLE');
  await writeFile(path, ' \n');
  assert.equal((await checkReportExport(receipt, 'synth', {})).reason, 'REPORT_EMPTY');
  await writeFile(path, Buffer.from([255]));
  assert.equal((await checkReportExport(receipt, 'synth', {})).reason, 'REPORT_UNREADABLE');
  await writeFile(path, '# Repository handoff\n');
  assert.equal((await checkReportExport(receipt, 'synth', { 'report.md': { encoding: 'utf8', data: '# Repository handoff\n' } })).reason, 'REPORT_UNCHANGED');
  receipt.cleanup = 'pending'; receipt.pending = [{ kind: 'agent', id: 'synth', action: 'delete-sandbox' }];
  assert.equal((await checkReportExport(receipt, 'synth', {})).status, 'verified');
  receipt.agents[0].artifacts = []; receipt.agents[0].cleanup = 'pending'; receipt.pending[0].action = 'collect-artifacts';
  assert.equal((await checkReportExport(receipt, 'synth', {})).status, 'pending');
  receipt.agents[0].cleanup = 'complete'; receipt.cleanup = 'complete'; receipt.pending = [];
  assert.equal((await checkReportExport(receipt, 'synth', {})).reason, 'REPORT_MISSING');
});

function collection(bytes) {
  return [{ type: 'file', path: 'report.md', mode: 0o644, bytes: bytes.length },
    { type: 'chunk', data: bytes.toString('base64') },
    { type: 'fileEnd', sha256: createHash('sha256').update(bytes).digest('hex') },
    { type: 'end', totalBytes: bytes.length, fileCount: 1, directoryCount: 0 }];
}

async function run(t, scenario = 'complete') {
  transport.reset(); transport.collectable = true;
  reportReads.beforeReturn = undefined; reportReads.completed = 0;
  const root = await directory(t), project = join(root, 'project');
  await mkdir(join(project, 'src'), { recursive: true });
  await writeFile(join(project, 'src/main.ts'), source);
  const prompt = 'Explain startup and the checks needed before changing the enabled flag.';
  const calls = [], questions = [];
  let sequence = 0, session, synthId;
  const first = new Map();
  const releaseRead = Promise.withResolvers();
  if (scenario === 'late-report') {
    reportReads.beforeReturn = () => releaseRead.promise;
    t.after(() => releaseRead.resolve());
  }
  if (scenario === 'missing-research-pending') transport.onStop = () => {
    throw Object.assign(new Error('Controlled execution stop uncertainty'), { code: 'FIXTURE_STOP_PENDING' });
  };
  async function call(agentId, operation, payload) {
    const credentials = transport.spawns.get(agentId).credentials;
    const response = await fetch(transport.url + '/call', { method: 'POST',
      headers: { authorization: `Bearer ${credentials.secretEnvironment.ANYSWARM_BRIDGE_TOKEN}` },
      body: JSON.stringify({ service_id: 'board', operation, operation_id: `board-${++sequence}`, payload }) });
    return response.json();
  }
  transport.onCollect = (agentId, spec) => {
    assert.equal(agentId, synthId); assert.deepEqual(spec.paths, ['report.md']);
    if (scenario === 'pending') throw Object.assign(new Error('Controlled collection unavailable'), { code: 'FIXTURE_COLLECTION_PENDING' });
    return collection(Buffer.from(scenario === 'empty-report' ? '\n' : '# Repository handoff\n\nThe flag is declared in src/main.ts:1 (finding #1).\n\nTests were not executed.\n'));
  };
  function arm() {
    transport.next = async inputId => {
      arm();
      const submission = transport.submissions.get(inputId);
      const agent = transport.spawns.get(submission.agentId);
      const researcherIndex = [...transport.spawns.keys()].indexOf(submission.agentId);
      calls.push({ profile: agent.options.profile, input: submission.input });
      if (agent.options.profile === 'researcher') {
        const review = first.has(submission.agentId);
        if (!review) {
          assert.ok(submission.input.includes(prompt));
          assert.deepEqual(agent.options.files['src/main.ts'].data, Buffer.from(source).toString('base64'));
          const forged = await call(submission.agentId, 'publish', { topic: 'x', summary: 'y', evidence, authorId: 'forged' });
          assert.equal(forged.ok, false);
          const invalidSource = await call(submission.agentId, 'publish', {
            topic: 'x', summary: 'y', evidence: [{ ...evidence[0], excerpt: 'invented source' }],
          });
          assert.equal(invalidSource.ok, false);
          if (scenario.startsWith('missing-research') && researcherIndex === 2) {
            first.set(submission.agentId, null);
          } else {
            const result = await call(submission.agentId, 'publish', { topic: 'Startup', summary: 'The enabled flag is exported.', evidence });
            assert.equal(result.ok, true, JSON.stringify(result));
            assert.equal(result.result.authorId, submission.agentId);
            first.set(submission.agentId, result.result.id);
          }
        } else if (!(scenario === 'missing-review' && researcherIndex === 2)) {
          const found = await call(submission.agentId, 'search', {});
          assert.equal(found.ok, true);
          const other = found.result.entries.find(entry => entry.authorId !== submission.agentId && entry.round === 'research');
          const result = await call(submission.agentId, 'publish', { topic: 'Cross-check', summary: 'The source corroborates this declaration; runtime behavior still needs tests.', evidence, cites: [other.id] });
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(result.result.round, 'review');
        }
      } else {
        synthId = submission.agentId;
        assert.ok(submission.input.includes(prompt));
        const denied = await call(synthId, 'publish', { topic: 'x', summary: 'y', evidence });
        assert.equal(denied.ok, false);
        const found = await call(synthId, 'search', {});
        assert.equal(found.result.entries.length, 6);
      }
      if (scenario === 'cancelled') await session.stop({ requestId: 'cancel-test', reason: 'Controlled cancellation' });
      agent.onEvent({ type: 'settled', outcome: 'completed', output: 'Controlled contract completion' });
    };
  }
  arm();
  const definition = scenario === 'late-report' ? { ...harness, run(context) {
    return harness.run({ ...context, async runWithRuntime(options) {
      const projected = await context.runWithRuntime(options);
      // The close wait already expired and detail was projected. Let the old
      // afterClose finish before the Harness assembles its acceptance fields.
      releaseRead.resolve();
      await new Promise(resolve => setImmediate(resolve));
      return projected;
    } });
  } } : harness;
  session = createHarnessSession(definition, { outputRoot: join(root, 'runs'), configuration: {
    sandbox: {}, image: 'fixture-image', model: 'selected', executor: 'pi',
    models: { selected: { provider: 'openai', model: 'configured-model', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } },
    turnTimeoutMs: 3000, closeTimeoutMs: scenario === 'late-report' ? 200 : 1500,
  } });
  session.onEvent(event => { if (event.type === 'question') questions.push(event); });
  await session.start({ cwd: project, prompt }, { requestId: 'start' });
  const result = await session.completion;
  assert.deepEqual(questions, []);
  assert.equal(await readFile(join(project, 'src/main.ts'), 'utf8'), source);
  assert.ok([...transport.spawns.values()].every(agent => agent.profile.model === 'selected' && agent.profile.image === 'fixture-image'));
  return { result, calls, first };
}

test('real HarnessSession and Runtime use explicit configuration, authenticated Board calls and all seven owned inputs', { timeout: 10_000 }, async t => {
  const { result, calls } = await run(t);
  assert.equal(result.outcome, 'completed', JSON.stringify(result));
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.export.status, 'complete');
  assert.equal(result.acceptance.status, 'verified');
  assert.equal(result.acceptance.semanticCorrectness, 'not-run');
  assert.equal(result.result.detail.board.total, 6);
  assert.deepEqual(result.result.detail.board.contributions.map(row => [row.research, row.review]), [[1, 1], [1, 1], [1, 1]]);
  assert.equal(calls.filter(call => call.profile === 'researcher').length, 6);
  assert.equal(calls.filter(call => call.profile === 'synthesizer').length, 1);
  assert.match(await readFile(result.artifacts.find(artifact => artifact.kind === 'report').path, 'utf8'), /src\/main.ts:1/);
  assert.equal(result.cleanup.receipt.agents.length, 4);
});

test('missing one researcher stops synthesis and retains a business failure separately from successful cleanup', { timeout: 10_000 }, async t => {
  const { result, calls } = await run(t, 'missing-research');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'RESEARCH_INCOMPLETE');
  assert.equal(result.result.businessFailure.code, 'RESEARCH_INCOMPLETE');
  assert.equal(result.result.cleanupFailure, null);
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.acceptance.status, 'unverified');
  assert.equal(calls.length, 3);
});

test('confirmed empty report fails business verification without fabricating a cleanup failure', { timeout: 10_000 }, async t => {
  const { result } = await run(t, 'empty-report');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'REPORT_EMPTY');
  assert.equal(result.acceptance.report.status, 'unverified');
  assert.equal(result.export.status, 'failed');
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.result.cleanupFailure, null);
});

test('one missing second-round review cannot be replaced by the other researchers\' extra records', { timeout: 10_000 }, async t => {
  const { result, calls } = await run(t, 'missing-review');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'REVIEW_INCOMPLETE');
  assert.equal(result.acceptance.research, 'verified');
  assert.equal(result.acceptance.review, 'unverified');
  assert.equal(result.acceptance.report.status, 'not-run');
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(calls.length, 6);
});

test('a contribution failure and uncertain execution cleanup retain independent evidence', { timeout: 10_000 }, async t => {
  const { result } = await run(t, 'missing-research-pending');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.result.businessFailure.code, 'RESEARCH_INCOMPLETE');
  assert.equal(result.result.cleanupFailure.code, 'CLEANUP_PENDING');
  assert.equal(result.cleanup.status, 'pending');
  assert.ok(result.cleanup.receipt.agents.every(agent => agent.execution === 'unknown'));
  const agents = result.cleanup.receipt.pending.filter(entry => entry.kind === 'agent');
  assert.equal(agents.length, 3);
  assert.ok(agents.every(entry => entry.action === 'stop-execution'));
});

test('a late post-close read cannot upgrade the frozen report check or contradict the retained timeout receipt', { timeout: 10_000 }, async t => {
  const { result } = await run(t, 'late-report');
  assert.equal(reportReads.completed, 1, 'The controlled read finished before the Harness assembled its final fields');
  assert.equal(result.result.cleanupFailure.code, 'CLOSE_WAIT_TIMEOUT');
  assert.equal(result.cleanup.receipt.cleanup, 'complete');
  assert.equal(result.cleanup.status, 'pending');
  assert.equal(result.result.detail.report.status, 'pending');
  assert.equal(result.acceptance.report.status, 'pending');
  assert.equal(result.export.status, 'pending');
  assert.equal(result.artifacts.some(artifact => artifact.kind === 'report'), false);
});

test('unconfirmed required collection remains export/acceptance pending with its original Runtime receipt', { timeout: 10_000 }, async t => {
  const { result } = await run(t, 'pending');
  assert.equal(result.outcome, 'completed');
  assert.equal(result.export.status, 'pending');
  assert.equal(result.acceptance.status, 'pending');
  assert.equal(result.acceptance.report.status, 'pending');
  assert.equal(result.cleanup.status, 'pending');
  assert.ok(result.cleanup.receipt.pending.some(entry => entry.action === 'collect-artifacts'));
  assert.equal(result.artifacts.some(artifact => artifact.kind === 'report'), false);
});

test('cancellation retains cancellation and close evidence without claiming completed checks', { timeout: 10_000 }, async t => {
  const { result } = await run(t, 'cancelled');
  assert.equal(result.outcome, 'cancelled');
  assert.notEqual(result.acceptance.status, 'verified');
  assert.equal(result.cleanup.status, 'complete');
  assert.ok(result.cleanup.receipt.agents.length > 0);
});

test('Runtime initialization failure is owned by runWithRuntime before any Agent is spawned', { timeout: 10_000 }, async t => {
  transport.reset();
  const root = await directory(t), project = join(root, 'project'); await mkdir(project);
  const session = createHarnessSession(harness, { outputRoot: join(root, 'runs'), configuration: {
    sandbox: {}, image: 'fixture-image', model: 'missing-alias', models: {}, turnTimeoutMs: 1000, closeTimeoutMs: 1000,
  } });
  await session.start({ cwd: project, prompt: 'Investigate the repository' }, { requestId: 'start' });
  const result = await session.completion;
  assert.equal(result.outcome, 'failed');
  assert.ok(result.result.businessFailure);
  assert.equal(result.acceptance.report.status, 'not-run');
  assert.equal(transport.spawns.size, 0);
});
