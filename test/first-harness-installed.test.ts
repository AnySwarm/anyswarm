import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { ownedContainers } from './fixtures/core-runtime-containers.js';
import { createServer } from 'node:http';
import test from 'node:test';
import { streamResponse } from '../scripts/local-setup-upstream.js';

const installedCli = process.env.ANYSWARM_RELEASE_CLI;
test('the installed Quickstart reads the README and reports the same result through Trace Viewer', {
  skip: !installedCli && 'Set ANYSWARM_RELEASE_CLI to the installed anyswarm binary',
  timeout: 150_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-quickstart-installed-'));
  let verified = false;
  t.after(() => {
    if (verified) return rm(directory, { recursive: true, force: true });
    t.diagnostic(`Retained Quickstart evidence at ${directory}`);
  });
  const heading = '# Hello from AnySwarm';
  await writeFile(join(directory, 'README.md'), heading + '\n');
  const model = 'gpt-5-mini';
  let arrivals = 0;
  let upstreamError: unknown;
  const modelServer = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/responses');
      let bytes = '';
      for await (const chunk of request) {
        bytes += chunk;
        assert.ok(bytes.length < 2 * 1024 * 1024);
      }
      const body = JSON.parse(bytes);
      assert.equal(body.model, model);
      const arrival = ++arrivals;
      assert.ok(arrival <= 2);
      const read = arrival === 1;
      if (!read) {
        const result = body.input.find(row => row.type === 'function_call_output' && row.call_id === 'call_read');
        assert.equal(result?.output?.trim(), heading);
      }
      const item = read
        ? { type: 'function_call', id: 'fc_read', call_id: 'call_read', name: 'read',
          arguments: JSON.stringify({ path: 'README.md' }) }
        : { type: 'message', id: 'msg_result', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: heading, annotations: [] }] };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamResponse(model, arrival, item));
    } catch (error) {
      upstreamError ??= error;
      response.writeHead(400).end();
    }
  });
  modelServer.listen(0, '127.0.0.1');
  await once(modelServer, 'listening');
  t.after(() => { modelServer.closeAllConnections(); modelServer.close(); });
  const address = modelServer.address();
  assert.ok(address && typeof address !== 'string');
  const { stdout } = await promisify(execFile)(installedCli!, [
    '--harness', 'subagents', '--prompt', 'Read README.md and report its heading.', '--output-dir', './runs',
  ], { cwd: directory, timeout: 105_000, env: { ...process.env,
    ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_URL: `http://127.0.0.1:${address.port}/v1/responses`, ANYSWARM_MODEL_PROTOCOL: 'responses',
  } });
  assert.ifError(upstreamError);
  assert.equal(arrivals, 2);
  const { result } = JSON.parse(stdout);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.result.business.output, heading);
  assert.equal(result.cleanup.status, 'complete');
  assert.deepEqual(await ownedContainers(result.result.runtimeId), []);

  const viewer = spawn(installedCli!, ['trace', '--root', './runs', '--port', '0'], {
    cwd: directory, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(viewer, 'close');
  t.after(async () => { viewer.kill(); await closed; });
  const lines = createInterface({ input: viewer.stdout });
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(5_000) });
  const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url);
  const id = encodeURIComponent(`${result.runId}/${result.result.runtimeId}`);
  const response = await fetch(`${url}/api/runs/${id}`, { signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 200);
  const trace = await response.json();
  assert.equal(trace.outcome.status, result.outcome);
  assert.equal(trace.outcome.output, result.result.business.output);
  assert.equal(trace.outcome.cleanup, result.cleanup.status);
  assert.equal(trace.agents.length, 1);
  verified = true;
});

for (const mode of ['released', 'sdk', 'rpc', 'foreground', 'foreground-default', 'cli-rpc-questions', 'source-rpc'] as const) {
  const directory = mode === 'released' ? process.env.ANYSWARM_FIRST_HARNESS_DIRECTORY : process.env.ANYSWARM_FIRST_HARNESS_CANDIDATE_DIRECTORY;
  test(`the installed first Harness verifies real Service handoff and exports exact bytes via ${mode}`, {
  skip: !directory && 'Set the installed first Harness directory for this mode',
  timeout: 180_000,
}, async t => {
  let workingDirectory = directory;
  if (mode === 'source-rpc') {
    // Keep the exact copied source free of compiled neighbours. Its installed
    // SDK and local CLI are still the same candidate already used by this gate.
    workingDirectory = await mkdtemp(join(directory, 'source-rpc-'));
    t.after(() => rm(workingDirectory, {recursive: true, force: true}));
    for (const name of ['config', 'handoff', 'harness', 'session']) {
      await copyFile(join(directory, 'node_modules/@anyswarm/core/examples/first-harness', name + '.ts'),
        join(workingDirectory, name + '.ts'));
    }
    assert.deepEqual((await readdir(workingDirectory)).sort(), ['config.ts', 'handoff.ts', 'harness.ts', 'session.ts']);
  }
  const model = 'gpt-5-mini';
  const channel = mode === 'foreground-default' ? 'preview' : 'verified-ci';
  let reference;
  let step = 0;
  let upstreamError;
  const publisher = `python3 - <<'PYTHON'
import json, pathlib, subprocess
command = ['swarm', 'service', 'invoke', 'handoff', 'publish']
bad = subprocess.run(command+['--reference=123', '--question=Which channel?', '--request-id=invalid-reference'], capture_output=True, text=True)
assert bad.returncode == ${mode === 'released' ? 2 : 1}, bad.stdout + bad.stderr
diagnostic = ${mode === 'released' ? 'json.loads(bad.stderr)' : "json.loads(bad.stdout)['error']"}
assert diagnostic['code'] == 'SERVICE_INPUT_INVALID'
assert diagnostic['details']['request_outcome'] == 'not_executed'
assert diagnostic['details']['validation'] == [{'pointer':'/reference','expected':'string','actual':'number'}]
ref = pathlib.Path('release-data.txt').read_text().strip()
good = subprocess.check_output(command+['--reference='+ref, '--question=Which channel?', '--request-id=publish-release'], text=True)
print(json.loads(good)${mode === 'released' ? '' : "['result']"}['reference'])
PYTHON`;
  const tool = (id: string, command: string) => ({
    type: 'function_call', id: `fc_${id}`, call_id: id, name: 'bash',
    arguments: JSON.stringify({ command, timeout: 30 }),
  });
  const finish = (id: string) => ({
    type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
  });
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/responses');
      let content = '';
      for await (const chunk of request) {
        content += chunk;
        assert.ok(content.length < 2 * 1024 * 1024);
      }
      const body = JSON.parse(content);
      assert.equal(body.model, model);
      const ordinal = ++step;
      const result = (id: string) => body.input.find(row => row.type === 'function_call_output' && row.call_id === id)?.output.trim();
      let item;
      if (ordinal === 1) item = tool('publish', publisher);
      else if (ordinal === 2) {
        reference = result('publish');
        assert.match(reference, /^[0-9a-f]{12}$/);
        item = finish('publish');
      } else if (ordinal === 3) {
        const userInput = body.input.filter(row => row.role === 'user')
          .flatMap(row => typeof row.content === 'string' ? [row.content] : row.content.map(part => part.text ?? ''))
          .find(text => text.startsWith(`The user chose channel ${channel}.`));
        assert.ok(userInput);
        const command = userInput.split('\n').find(line => line.startsWith('swarm service invoke handoff take --request-id take-release | '));
        assert.ok(command);
        item = tool('take', `set -e -o pipefail\n${command}\ncat delivery.txt`);
      } else {
        assert.equal(ordinal, 4);
        assert.equal(result('take'), `reference=${reference}\nchannel=${channel}`);
        item = finish('take');
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamResponse(model, ordinal, item));
    } catch (error) {
      upstreamError ??= error;
      response.writeHead(400);
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const inputDirectory = join(workingDirectory, 'input');
  await mkdir(inputDirectory, { recursive: true });
  const foreground = mode === 'foreground' || mode === 'foreground-default';
  const cliQuestions = mode === 'cli-rpc-questions';
  const prompt = 'Prepare a release handoff.';
  const args = mode === 'source-rpc' ? [
    join(directory, 'node_modules/.bin/anyswarm'), 'run', './session.ts', '--rpc', inputDirectory, prompt,
  ] : mode === 'released' ? ['dist/main.js'] : foreground || cliQuestions ? [
    'node_modules/.bin/anyswarm', '--harness', './dist/harness.js',
    ...(cliQuestions ? ['--mode', 'rpc', '--interaction', 'questions'] : ['--cwd', inputDirectory, '--prompt', prompt]),
  ] : ['dist/session.js', ...(mode === 'rpc' ? ['--rpc'] : []), inputDirectory, prompt];
  const child = spawn(process.execPath, args, {
    cwd: workingDirectory, stdio: 'pipe', signal: AbortSignal.timeout(160_000),
    env: { ...process.env, PATH: join(directory, 'node_modules/.bin') + ':' + process.env.PATH,
      ANYSWARM_FIRST_CHANNEL: mode === 'foreground-default' ? undefined : channel,
      ANYSWARM_MODEL_URL: `http://127.0.0.1:${address.port}/v1/responses`, ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_PROTOCOL: 'responses' },
  });
  const closed = once(child, 'close');
  let output = '';
  let errors = '';
  let replied = false;
  const records: any[] = [];
  if (foreground || cliQuestions) {
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      try {
        const frame = JSON.parse(line);
        records.push(frame);
        if (cliQuestions && frame.type === 'ready') {
          child.stdin.write(JSON.stringify({ id: 'start', operation: 'run', input: { cwd: inputDirectory, prompt } }) + '\n');
        }
        const event = frame.sessionEvent;
        if (cliQuestions && !replied && event?.type === 'question' && event.question.status === 'pending') {
          replied = true;
          child.stdin.write(JSON.stringify({ id: 'answer', operation: 'answer',
            input: { questionId: event.question.questionId, answer: channel } }) + '\n');
        }
      } catch (error) { upstreamError ??= error; }
    });
  }
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    if (!replied && output.includes('Publisher asks: Which channel?')) {
      replied = true;
      child.stdin.end(channel + '\n');
    }
  });
  child.stderr.setEncoding('utf8').on('data', chunk => {
    errors += chunk;
    if (!replied && (mode === 'sdk' || mode === 'rpc' || mode === 'source-rpc') && errors.includes('Which channel?')) {
      replied = true;
      child.stdin.write(channel + '\n');
    }
  });
  child.stdin.on('error', () => {});
  const [code] = await closed;
  assert.ifError(upstreamError);
  assert.equal(code, 0, output + errors);
  assert.equal(step, 4);
  if (mode === 'released') {
    assert.ok(replied);
    const receiptStart = output.lastIndexOf('{\n  "runtimeId":');
    assert.ok(receiptStart >= 0, output);
    const summary = JSON.parse(output.slice(receiptStart));
    assert.equal(summary.business.ok, true);
    assert.equal(summary.cleanup.status, 'complete');
    assert.deepEqual(summary.cleanup.pending, []);
    assert.notEqual(summary.handoff.author, summary.handoff.reader);
    assert.equal(summary.handoff.publishRequestId, 'publish-release');
    assert.equal(summary.handoff.requestId, 'take-release');
    const artifact = await readFile(summary.verification.file);
    assert.deepEqual(artifact, Buffer.from(`reference=${reference}\nchannel=${channel}\n`));
    assert.equal(summary.verification.sha256, createHash('sha256').update(artifact).digest('hex'));
    return;
  }

  assert.equal(replied, !foreground);
  if (cliQuestions) {
    assert.equal(records[0].type, 'ready');
    assert.ok(records.some(frame => frame.type === 'reply' && frame.id === 'start'));
    assert.ok(records.some(frame => frame.type === 'reply' && frame.id === 'answer' && frame.result.status === 'answered'));
  }
  const result = foreground || cliQuestions ? records.find(frame => frame.type === 'result')?.result : JSON.parse(output);
  assert.ok(result, output);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.export.status, 'complete');
  assert.equal(result.cleanup.status, 'complete');
  assert.equal(result.acceptance.status, 'verified');
  assert.equal(result.reportSaveFailure, null);
  assert.equal(result.result.handoff.channel, channel);
  assert.notEqual(result.result.handoff.author, result.result.handoff.read.reader);
  assert.equal(result.result.handoff.publishRequestId, 'publish-release');
  assert.equal(result.result.handoff.read.requestId, 'take-release');
  if (foreground) {
    assert.deepEqual(result.questions, []);
    assert.equal(records.some(frame => frame.sessionEvent?.type === 'question'), false);
  }
  if (replied) assert.equal(result.questions[0].answer, channel);
  const artifact = await readFile(result.acceptance.file);
  assert.deepEqual(artifact, Buffer.from(`reference=${reference}\nchannel=${channel}\n`));
  assert.equal(result.acceptance.sha256, createHash('sha256').update(artifact).digest('hex'));
  const saved = JSON.parse(await readFile(result.reportPath, 'utf8'));
  assert.equal(saved.runId, result.runId);
  assert.deepEqual(saved.acceptance, result.acceptance);
  assert.deepEqual(await ownedContainers(result.result.runtimeId), []);
});
}
