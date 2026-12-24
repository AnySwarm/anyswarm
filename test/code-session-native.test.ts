import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import code from '../use-cases/code/project.js';
import { createHarnessSession, createPiExecutor } from '../src/core/index.js';
import { streamResponse } from './fixtures/core-controlled-upstream.js';
import { ownedContainers } from './fixtures/core-runtime-containers.js';

const exec = promisify(execFile);

test('Code edits with one Root and integrates a concurrently delegated editor through public controls', {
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
  const concurrentRootEdit = Promise.withResolvers<void>();
  const start = performance.now();
  const firstRequests: Record<string, number> = {};
  const upstream = createServer(async (incoming, response) => {
    try {
      const { input, tools } = JSON.parse(await new Response(incoming).text());
      const tool = (name: string) => tools.find((candidate: { name: string }) => candidate.name === 'as__code__' + name)?.name;
      const isRoot = Boolean(tool('spawn_agent'));
      const messages: string[] = input.filter((item: { role?: string }) => item.role === 'user')
        .map(({ content }: { content: unknown }) => typeof content === 'string' ? content : JSON.stringify(content));
      const task = messages.map(message => message.split('Current task:').at(-1)!)
        .findLast(message => /turn-[1-7]/.test(message)) ?? '';
      const turn = Number(task.match(/turn-(\d)/)?.[1]);
      assert.ok((turn >= 1 && turn <= 4) || turn === 7);
      const role = isRoot ? 'root' : 'editor';
      firstRequests[`${role}-${turn}`] ??= Math.round(performance.now() - start);
      const id = `${role}_code_${turn}`;
      const result = (step: string): string | undefined => input.find(({ type, call_id }: { type: string; call_id: string }) =>
        type === 'function_call_output' && call_id === id + '_' + step)?.output;
      const service = (step: string) => {
        const reply = JSON.parse(result(step)!);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        return reply.result;
      };
      const call = (step: string, name: string, args: unknown) => ({
        type: 'function_call', id: id + '_' + step, call_id: id + '_' + step, name, arguments: JSON.stringify(args),
      });
      const bash = (step: string, command: string) => call(step, 'bash', { command, timeout: 5 });
      const finished = { type: 'message', id, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: role + ' completed turn ' + turn, annotations: [] }] };
      const question = isRoot ? turn === 5 ? 'Should the interrupted Root continue?' : undefined :
        turn === 4 ? 'Should the right editor continue?' : undefined;
      let item = finished as ReturnType<typeof call> | typeof finished;
      if (isRoot && (turn === 3 || turn === 4)) {
        if (!result('spawn')) item = call('spawn', tool('spawn_agent'), { task: `Edit only right.mjs for turn-${turn}.` });
        else if (!result('edit')) item = bash('edit',
          `grep -Fx 'updated between turns' local.txt && printf '%s\\n' 'export const value = ${turn};' > left.mjs && printf CODE_ROOT_OK`);
        else {
          assert.match(result('edit')!, /CODE_ROOT_OK/);
          if (turn === 3) concurrentRootEdit.resolve();
          if (!result('collect')) item = call('collect', tool('wait_agent'), { agentId: service('spawn').agentId });
          else {
            const child = service('collect');
            if (turn === 3) {
              assert.deepEqual(child.paths, ['right.mjs']);
              assert.equal(child.totalPaths, 1);
              assert.equal(child.nextOffset, null);
              assert.equal(child.complete, true);
              assert.match(child.output, /editor completed/);
              if (result('integrate')) {
                assert.match(result('integrate')!, /CODE_INTEGRATED_OK/);
                if (!result('resolve')) item = call('resolve', tool('resolve_agent'), { agentId: child.agentId, paths: ['right.mjs'] });
                else assert.equal(service('resolve').totalResolved, 1);
              }
              else {
                const patch = Buffer.from(child.patch).toString('base64');
                item = bash('integrate', `printf '%s' '${patch}' | base64 -d | git apply -p2 &&
                  grep -Fx 'export const value = 3;' left.mjs && grep -Fx 'export const value = 3;' right.mjs &&
                  printf '%s\\n' 'export const value = 30;' > right.mjs && printf CODE_INTEGRATED_OK`);
              }
            } else assert.equal(child.status, 'interrupted');
          }
        }
      } else if (isRoot) {
        const command = turn === 7 ? "printf '%s\\n' 'export const answer = 99;' > answer.mjs && printf CODE_ROOT_OK" : turn < 3
          ? `grep -Fx 'export const answer = ${40 + turn};' answer.mjs && grep -Fx 'untracked user work' local.txt &&
            printf '%s\\n' 'export const answer = ${41 + turn};' > answer.mjs && printf CODE_ROOT_OK`
          : `grep -Fx 'export const value = 30;' right.mjs &&
            printf '%s\\n' 'export const value = ${turn};' > right.mjs && printf CODE_ROOT_OK`;
        if (!result('edit')) item = bash('edit', command);
        else {
          assert.match(result('edit')!, /CODE_ROOT_OK/);
          if (question && !result('ask')) item = call('ask', tool('ask'), { text: question });
        }
      } else if (question && !result('ask')) {
        item = call('ask', tool('ask'), { text: question });
      } else if (turn === 3) {
        await concurrentRootEdit.promise;
        if (!result('edit')) item = bash('edit', "printf '%s\\n' 'export const value = 3;' > right.mjs && printf CODE_EDITOR_OK");
        else assert.match(result('edit')!, /CODE_EDITOR_OK/);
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
  const observed = Array.from({ length: 5 }, () => Promise.withResolvers<any>());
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
  async function result(index: number, expected = 'applied', verification = 'passed') {
    const event = await Promise.race([observed[index].promise, session.completion]);
    if (upstreamFailure) throw upstreamFailure;
    assert.equal(event.outcome, expected, JSON.stringify(event));
    assert.equal(event.verification.status, verification);
    return event;
  }
  const first = await result(0);
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 42;\n');
  assert.ok(first.filesSentBytes > 0);
  assert.equal(first.sandboxesStarted, 1);
  assert.deepEqual(first.members.map(member => member.role), ['root']);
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
  assert.equal(second.sandboxesStarted, 0);
  assert.deepEqual(second.members.map(member => member.role), ['root']);
  assert.equal(second.members[0].agentId, first.members[0].agentId);
  const codeService = (await session.services.list()).find(service => service.name === 'code');
  assert.ok(codeService);
  const running = await ownedContainers(codeService.runtimeId);
  assert.equal(running.length, 1);
  const { stdout: stats } = await exec('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', ...running], { timeout: 12_000 });

  await writeFile(join(cwd, 'local.txt'), 'updated between turns\n');
  await session.input('Run two independent edits for turn-3.', { requestId: 'parallel' });
  const merged = await result(2);
  assert.deepEqual(merged.applied.paths, ['left.mjs', 'right.mjs']);
  assert.equal(new Set(merged.members.map(member => member.agentId)).size, 2);
  assert.equal(await readFile(join(cwd, 'left.mjs'), 'utf8'), 'export const value = 3;\n');
  assert.equal(await readFile(join(cwd, 'right.mjs'), 'utf8'), 'export const value = 30;\n');
  assert.deepEqual(merged.members.find(member => member.role === 'editor').resolvedPaths, ['right.mjs']);
  assert.equal(merged.members.find(member => member.role === 'editor').resolvedPathCount, 1);
  assert.equal(merged.sandboxesStarted, 1);
  assert.equal(merged.members[0].agentId, first.members[0].agentId);
  assert.equal(await readFile(join(cwd, 'local.txt'), 'utf8'), 'updated between turns\n');

  await session.input('Run two independent edits for turn-4.', { requestId: 'parallel-control' });
  const stoppedEditor = await Promise.race([editorQuestion.promise, session.completion, observed[3].promise]);
  assert.equal(typeof stoppedEditor, 'string', JSON.stringify(stoppedEditor));
  assert.equal((await ownedContainers(codeService.runtimeId)).length, 2);
  const stopped = await session.agents.stop(stoppedEditor, { requestId: 'stop-right' });
  const stopReceipt = 'core' in stopped ? stopped.core : stopped;
  assert.ok('execution' in stopReceipt, JSON.stringify(stopReceipt));
  assert.equal(stopReceipt.execution, 'stopped');
  const partial = await result(3, 'partial');
  assert.deepEqual(partial.applied.paths, ['left.mjs']);
  assert.ok(partial.members.some(member => member.agentId === stoppedEditor && member.status === 'interrupted'));
  assert.equal(await readFile(join(cwd, 'left.mjs'), 'utf8'), 'export const value = 4;\n');
  assert.equal(await readFile(join(cwd, 'right.mjs'), 'utf8'), 'export const value = 30;\n');
  await session.input('Make a deliberately invalid change for turn-7.', { requestId: 'failed-check' });
  const rejected = await result(4, 'check-failed', 'failed');
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 43;\n');
  assert.equal(rejected.verification.exitCode, 1);
  assert.match(await readFile(rejected.candidateDiff, 'utf8'), /\+export const answer = 99;/);
  await session.stop({ requestId: 'finish' });
  const finished = (await session.completion)!;
  assert.equal(finished.cleanup.status, 'complete');
  assert.deepEqual(await ownedContainers(codeService.runtimeId), []);
  t.diagnostic(JSON.stringify({ firstRequestsMs: firstRequests, stats: stats.trim().split('\n'),
    first: [first.filesSentBytes, first.filesReceivedBytes], second: [second.filesSentBytes, second.filesReceivedBytes] }));
});
