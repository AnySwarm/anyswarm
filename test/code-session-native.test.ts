import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { promisify } from 'node:util';
import code from '../examples/code/project.js';
import { createHarnessSession, createPiExecutor } from '../src/core/index.js';
import { streamResponse } from './fixtures/core-controlled-upstream.js';
import { ownedContainers } from './fixtures/core-runtime-containers.js';
import { installNativeNotesExample } from './fixtures/notes-installed-package.js';

const exec = promisify(execFile);

test('Code reuses native editors and integrates independent work through public controls', {
  skip: process.env.ANYSWARM_CODE_NATIVE_TEST !== '1' && 'Requires a pinned local Pi Worker and OpenSandbox', timeout: 180_000,
}, async t => {
  const image = process.env.ANYSWARM_CORE_TEST_IMAGE;
  assert.match(image ?? '', /^sha256:[a-f0-9]{64}$/);
  const cwd = await mkdtemp(join(tmpdir(), 'anys-code-project-'));
  const outputRoot = await mkdtemp(join(tmpdir(), 'anys-code-runs-'));
  let closeRun: (() => Promise<void>) | undefined;
  let closeUpstream: (() => void) | undefined;
  t.after(async () => {
    try { await closeRun?.(); }
    finally {
      closeUpstream?.();
      await Promise.all([cwd, outputRoot].map(path => rm(path, { recursive: true, force: true })));
    }
  });
  await exec('git', ['init', '-q'], { cwd });
  await writeFile(join(cwd, 'answer.mjs'), 'export const answer = 40;\n');
  await exec('git', ['add', 'answer.mjs'], { cwd });
  await writeFile(join(cwd, 'answer.mjs'), 'export const answer = 41;\n');
  await writeFile(join(cwd, 'local.txt'), 'untracked user work\n');
  await writeFile(join(cwd, 'project.test.mjs'), [
    "import assert from 'node:assert/strict';", "import {answer} from './answer.mjs';",
    "import {existsSync} from 'node:fs';", 'assert.ok(answer === 42 || answer === 43);',
    "if (existsSync('package.json')) assert.ok(existsSync('left.mjs') || answer === 42);",
  ].join('\n'));

  let sequence = 0;
  let upstreamFailure: unknown;
  let terminalProbe = false;
  let steeringObserved = false;
  const answered = new Set<string>();
  const start = performance.now();
  const firstRequests: Record<string, number> = {};
  const upstream = createServer(async (incoming, response) => {
    try {
      const { input, tools } = JSON.parse(await new Response(incoming).text());
      const delegate = tools.find(({ name }: { name: string }) => /code.*delegate/.test(name));
      const messages: string[] = input.filter((item: { role?: string }) => item.role === 'user')
        .map(({ content }: { content: unknown }) => typeof content === 'string' ? content : JSON.stringify(content));
      const task = messages.map(message => message.split('Current task:').at(-1)!)
        .findLast(message => /turn-[1-6]/.test(message)) ?? '';
      const turn = Number(task.match(/turn-(\d)/)?.[1]);
      assert.ok(turn >= 1 && turn <= (terminalProbe ? 6 : 4));
      const side = task.includes('left') ? 'left' : 'right';
      const role = delegate ? 'root' : 'editor-' + side;
      if (terminalProbe && role === 'editor-right' && turn === 3) {
        steeringObserved ||= messages.some(message => message.includes('Keep the requested value'));
      }
      firstRequests[`${role}-${turn}`] ??= Math.round(performance.now() - start);
      const id = `${role}_code_${turn}`;
      const output = (callId: string) => input.find(({ type, call_id }: { type: string; call_id: string }) =>
        type === 'function_call_output' && call_id === callId)?.output;
      const previous = output(id);
      const questionId = id + '_question';
      const answer = output(questionId);
      const question = delegate ? undefined : turn === 4 && side === 'right' ? 'Should the right editor continue?' :
        terminalProbe && turn === 4 ? 'Should the left editor finish?' :
          terminalProbe && turn === 3 && side === 'right' ? 'What value should the right editor write?' :
            terminalProbe && turn === 5 ? 'Should the interrupted editor continue?' : undefined;
      const expectedAnswer = terminalProbe && (question === 'Should the left editor finish?' ? 'proceed' :
        question === 'What value should the right editor write?' ? '3' : undefined);
      let item;
      if (previous) {
        if (!delegate) assert.match(previous, /CODE_EDITOR_OK/);
        else if (turn !== 5) assert.match(previous, turn < 3 ? /answer\.mjs/ : turn === 6 ? /right\.mjs/ : /left\.mjs/);
        item = { type: 'message', id, role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: role + ' completed turn ' + turn, annotations: [] }] };
      } else {
        const ask = tools.find(({ name }: { name: string }) => /code.*ask/.test(name));
        if (answer && expectedAnswer) {
          assert.match(answer, new RegExp('"answer"\\s*:\\s*"' + expectedAnswer + '"'));
          answered.add(expectedAnswer);
        }
        const command = turn < 3
          ? `grep -Fx 'export const answer = ${40 + turn};' answer.mjs && grep -Fx 'untracked user work' local.txt && printf '%s\\n' 'export const answer = ${41 + turn};' > answer.mjs && printf CODE_EDITOR_OK`
          : `printf '%s\\n' 'export const value = ${turn};' > ${side}.mjs && printf CODE_EDITOR_OK`;
        const tasks = turn < 3 ? [`Edit answer.mjs for turn-${turn}.`] : turn < 5 ?
          [`Edit only left.mjs for turn-${turn}.`, `Edit only right.mjs for turn-${turn}.`] :
          [`Edit only right.mjs for turn-${turn}.`];
        const call = delegate ? { id, name: delegate.name, args: { tasks } } :
          question && !answer ? { id: questionId, name: ask.name, args: { text: question } } :
            question && !expectedAnswer ? undefined : { id, name: 'bash', args: { command, timeout: 5 } };
        item = call ? { type: 'function_call', id: call.id, call_id: call.id, name: call.name, arguments: JSON.stringify(call.args) } :
          { type: 'message', id, role: 'assistant', status: 'completed',
            content: [{ type: 'output_text', text: 'Editor stopped', annotations: [] }] };
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamResponse('k3', ++sequence, item));
    } catch (error) {
      upstreamFailure = error;
      response.writeHead(400);
      response.end('Unexpected Code tool exchange');
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  closeUpstream = () => { upstream.closeAllConnections(); upstream.close(); };

  const configuration = {
    image, executor: createPiExecutor({ version: '1.3.0' }), workTimeoutMs: 20_000, closeTimeoutMs: 20_000,
    sandbox: { lifecycleBaseUrl: process.env.ANYSWARM_CORE_TEST_LIFECYCLE_URL ?? 'http://127.0.0.1:8080/v1',
      apiKey: process.env.ANYSWARM_CORE_TEST_API_KEY, resourceLimits: { cpu: '1', memory: '1Gi' } },
    connection: { advertiseHost: process.env.ANYSWARM_CORE_TEST_ADVERTISE_HOST ?? '172.17.0.1', bindHost: '0.0.0.0',
      modelGateway: { maxRequests: 36, requestTimeoutMs: 10000 } },
    models: { default: { provider: 'controlled', model: 'k3', capabilities: { tools: true, reasoning: false, contextWindow: 32_768, maxOutputTokens: 2048 },
      upstream: { url: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1/responses`, headers: {} } } },
    check: [process.execPath, '--test', 'project.test.mjs'],
  };
  const session = createHarnessSession(code, { outputRoot, lifetime: 'interactive', clientCapabilities: { questions: true }, configuration });
  const observed = Array.from({ length: 4 }, () => Promise.withResolvers<any>());
  const diffEvents: Array<{ summary: string; path?: string }> = [];
  const editorQuestion = Promise.withResolvers<string>();
  session.onEvent(event => {
    if (event.type === 'event' && event.event?.kind === 'code-turn') observed[event.event.turn - 1]?.resolve(event.event);
    if (event.type === 'event' && event.event?.kind === 'code-diff') diffEvents.push(event.event);
    if (event.type === 'question' && event.question.text === 'Should the right editor continue?' &&
        event.question.status === 'pending' && event.question.agentId) editorQuestion.resolve(event.question.agentId);
  });
  await session.start({ cwd, prompt: 'Run turn-1 of the coding task.' }, { requestId: 'start' });
  closeRun = async () => { await session.stop({ requestId: 'finish' }); await session.completion; };
  async function result(index: number, expected = 'applied') {
    const event = await Promise.race([observed[index].promise, session.completion]);
    if (upstreamFailure) throw upstreamFailure;
    assert.equal(event.outcome, expected, JSON.stringify(event));
    assert.equal(event.verification.status, 'passed');
    return event;
  }
  const first = await result(0);
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 42;\n');
  assert.ok(first.filesSentBytes > 0);
  assert.ok((await session.describe()).input.commands?.includes('diff'));
  const diff = await session.input('/diff', { requestId: 'diff-after-first-turn' });
  assert.deepEqual(diff.result, { disposition: 'reported' });
  assert.ok(diffEvents.some(event => event.summary.includes('answer.mjs')));
  assert.ok(diffEvents.some(event => event.summary.includes('+export const answer = 42;')));
  assert.ok(diffEvents.some(event => event.path === first.diff));
  await session.input('Run turn-2 of the coding task.', { requestId: 'next' });
  const second = await result(1);
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 43;\n');
  assert.equal(await readFile(join(cwd, 'local.txt'), 'utf8'), 'untracked user work\n');
  assert.equal(second.filesSentBytes, 0);
  assert.equal(second.members[0].agentId, first.members[0].agentId);
  const codeService = (await session.services.list()).find(service => service.name === 'code');
  assert.ok(codeService);
  const running = await ownedContainers(codeService.runtimeId);
  assert.equal(running.length, 2);
  const { stdout: stats } = await exec('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', ...running], { timeout: 12_000 });

  await session.input('Run two independent edits for turn-3.', { requestId: 'parallel' });
  const merged = await result(2);
  assert.deepEqual(merged.applied.paths, ['left.mjs', 'right.mjs']);
  assert.equal(new Set(merged.members.map(member => member.agentId)).size, 2);
  assert.equal(await readFile(join(cwd, 'left.mjs'), 'utf8'), 'export const value = 3;\n');
  assert.equal(await readFile(join(cwd, 'right.mjs'), 'utf8'), 'export const value = 3;\n');
  assert.equal((await ownedContainers(codeService.runtimeId)).length, 2);

  await session.input('Run two independent edits for turn-4.', { requestId: 'parallel-control' });
  const stoppedEditor = await Promise.race([editorQuestion.promise, session.completion, observed[3].promise]);
  assert.equal(typeof stoppedEditor, 'string', JSON.stringify(stoppedEditor));
  const stopped = await session.agents.stop(stoppedEditor, { requestId: 'stop-right' });
  const stopReceipt = 'core' in stopped ? stopped.core : stopped;
  assert.ok('execution' in stopReceipt, JSON.stringify(stopReceipt));
  assert.equal(stopReceipt.execution, 'stopped');
  const partial = await result(3, 'partial');
  assert.deepEqual(partial.applied.paths, ['left.mjs']);
  assert.ok(partial.members.some(member => member.agentId === stoppedEditor && member.status === 'interrupted'));
  assert.equal(await readFile(join(cwd, 'left.mjs'), 'utf8'), 'export const value = 4;\n');
  assert.equal(await readFile(join(cwd, 'right.mjs'), 'utf8'), 'export const value = 3;\n');
  await session.stop({ requestId: 'finish' });
  const finished = (await session.completion)!;
  assert.equal(finished.cleanup.status, 'complete');
  assert.deepEqual(await ownedContainers(codeService.runtimeId), []);
  t.diagnostic(JSON.stringify({ firstRequestsMs: firstRequests, stats: stats.trim().split('\n'),
    first: [first.filesSentBytes, first.filesReceivedBytes], second: [second.filesSentBytes, second.filesReceivedBytes] }));

  if (process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE) {
    const installed = await installNativeNotesExample();
    try {
      const reports = join(installed.directory, 'code-reports');
      const config = join(installed.directory, 'code-config.mjs');
      await writeFile(config, 'export default ' + JSON.stringify({ ...configuration, executor: 'pi',
        check: undefined }), { mode: 0o600 });
      await writeFile(join(cwd, 'answer.mjs'), 'export const answer = 41;\n');
      await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test project.test.mjs' } }));
      await Promise.all(['left.mjs', 'right.mjs'].map(path => rm(join(cwd, path))));
      terminalProbe = true;
      try {
        await exec('python3', [fileURLToPath(new URL('./fixtures/anyswarm-tui-code-native.py', import.meta.url)),
          join(installed.directory, 'node_modules/.bin/anys'), cwd, config, reports], { env: installed.env, timeout: 85_000 });
      } catch (error) { throw upstreamFailure ?? error; }
      if (upstreamFailure) throw upstreamFailure;
      const runs = await readdir(reports);
      assert.equal(runs.length, 1);
      const report = JSON.parse(await readFile(join(reports, runs[0], 'project-run.json'), 'utf8'));
      assert.equal(report.cleanup.status, 'complete');
      const turns = report.result.business.turns;
      assert.deepEqual(turns.map(turn => turn.verification?.status), ['passed', 'unverified', 'passed', 'passed', undefined, 'passed']);
      assert.match(await readFile(turns[1].diff, 'utf8'), /-export const answer = 42;\n\+export const answer = 43;/);
      assert.deepEqual(turns[2].applied.paths, ['left.mjs', 'right.mjs']);
      assert.equal(turns[3].outcome, 'partial');
      assert.deepEqual(turns[3].applied.paths, ['left.mjs']);
      assert.ok(turns[3].members.some(member => member.status === 'interrupted'));
      assert.equal(turns[4].outcome, 'interrupted');
      assert.deepEqual(turns[5].applied.paths, ['right.mjs']);
      assert.deepEqual(answered, new Set(['3', 'proceed']));
      assert.ok(steeringObserved, 'The addressed editor receives terminal steering in its model context');
      t.diagnostic(`Installed archive ${installed.metadata.sha256} ran six turns with inline questions, diff, member controls and interrupt recovery in a real PTY`);
    } finally { await installed.close(); }
  }
});
