import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createRuntime, createSandbox, ServiceRegistry } from '@anyswarm/anyswarm';
import { createCoreModelAccess, snapshotModel } from '../src/core/model/model-access.js';
import { selectExecutorDriver } from '../src/core/sandbox/executor-driver.js';
import { streamResponse } from '../scripts/local-setup-upstream.js';
import { OpenSandboxManager as ControlledManager } from './fixtures/core-pi-transport.js';

const capabilities = { contextWindow: 16384, maxOutputTokens: 512, tools: false, reasoning: true };
const modelConfig = (thinkingLevelMap?: unknown) => ({ provider: 'custom_reasoning', model: 'user-model-a',
  capabilities: { ...capabilities, ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }) },
  upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } });

test('model thinking mappings are validated and captured independently of caller mutation', () => {
  const mapping = { off: 'none', high: null, xhigh: 'xhigh', medium: 'max' };
  const snapshot = snapshotModel(modelConfig(mapping), 'pi');
  mapping.xhigh = 'high';
  assert.equal(snapshot.capabilities.thinkingLevelMap.xhigh, 'xhigh');
  assert.ok(Object.isFrozen(snapshot.capabilities.thinkingLevelMap));
  assert.deepEqual(snapshotModel(modelConfig(), 'pi').capabilities, capabilities);
  for (const invalid of [null, [], { unknown: 'high' }, { max: 'max' }, { high: 1 }, { xhigh: '' }, { xhigh: 'x\n' }]) {
    assert.throws(() => snapshotModel(modelConfig(invalid), 'pi'), error => {
      assert.equal(error.code, 'INVALID_CONFIG');
      assert.match(error.message, /thinkingLevelMap/);
      return true;
    });
  }
});

// Exercise the generated catalog, scoped Host gateway, Guest bridge and actual
// pinned Pi together. Only the upstream is synthetic; no paid model is used.
async function native(t, options = {}) {
  const { protocol = 'responses', thinkingLevelMap, reasoning = true } = options;
  const thinkingLevel = Object.hasOwn(options, 'thinkingLevel') ? options.thinkingLevel : 'xhigh';
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-thinking-'));
  const requests: any[] = [];
  let failure: Error | undefined;
  const upstream = createServer(async (request, response) => {
    try {
      assert.equal(request.url, protocol === 'responses' ? '/v1/responses' : '/v1/chat/completions');
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        assert.ok(bytes <= 1024 * 1024);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      assert.equal(body.model, 'user-model-a');
      assert.ok(requests.length <= 3);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (protocol === 'responses') {
        response.end(streamResponse(body.model, requests.length, {
          type: 'message', id: `msg_thinking_${requests.length}`, role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'CONTROLLED_THINKING_COMPLETE', annotations: [] }],
        }));
      } else {
        const frame = value => `data: ${JSON.stringify(value)}\n\n`;
        const identity = { id: `chat_thinking_${requests.length}`, model: body.model, object: 'chat.completion.chunk', created: 1 };
        response.end(frame({ ...identity, choices: [{ index: 0, delta: { role: 'assistant', content: 'CONTROLLED_THINKING_COMPLETE' }, finish_reason: null }] }) +
          frame({ ...identity, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 } }) + 'data: [DONE]\n\n');
      }
    } catch (error) {
      failure = error;
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  let access;
  let child;
  let exited;
  t.after(async () => {
    if (child?.exitCode === null && child?.signalCode === null) child.kill('SIGTERM');
    if (exited) await Promise.race([exited, delay(1000).then(() => child.kill('SIGKILL'))]);
    await access?.close();
    await new Promise<void>(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); });
    await rm(directory, { recursive: true, force: true });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const endpoint = protocol === 'responses' ? 'responses' : 'chat/completions';
  const config = { driver: selectExecutorDriver('pi'),
    modelGateway: { host: '127.0.0.1', advertiseHost: '127.0.0.1', requestTimeoutMs: 5000, maxOutputTokens: 512, maxRequests: 3 },
    models: { custom: { ...modelConfig(thinkingLevelMap), protocol,
      capabilities: { ...modelConfig(thinkingLevelMap).capabilities, reasoning },
      upstream: { url: `http://127.0.0.1:${upstream.address().port}/v1/${endpoint}`, headers: {} } } } };
  access = await createCoreModelAccess({ runtimeId: 'thinking-runtime', outputDir: directory, config,
    getAgent: id => id === 'thinking-agent' ? { profile: 'researcher', model: 'custom', status: 'idle' } : undefined });
  const credentials = access.credentialsForAgent('thinking-agent', 'custom');
  const agentDir = join(directory, 'agent');
  await mkdir(agentDir);
  const catalog = JSON.parse(credentials.catalogContent);
  // The native Worker expands these two protected environment placeholders
  // before launching the bridge; keep the generated model entry untouched.
  catalog.providers.custom_reasoning.baseUrl = credentials.baseUrl;
  catalog.providers.custom_reasoning.apiKey = credentials.token;
  await writeFile(join(agentDir, 'models.json'), JSON.stringify(catalog));
  await writeFile(join(directory, 'prompt'), 'Respond to the controlled test input.');
  await writeFile(join(directory, 'bridge.json'), JSON.stringify({
    args: ['--provider', 'custom_reasoning', '--model', 'user-model-a', '--system-prompt', join(directory, 'prompt')],
    configuration: { ...(thinkingLevel === undefined ? {} : { thinkingLevel }), tools: [], compaction: { enabled: false }, retry: { enabled: true } },
  }));
  child = spawn(process.execPath, [new URL('../scripts/pi-session-bridge.js', import.meta.url).pathname, join(directory, 'bridge.json')], {
    cwd: directory, env: { ...process.env, ...credentials.environment, ...credentials.secretEnvironment, PI_CODING_AGENT_DIR: agentDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', data => stderr += data);
  const records: any[] = [];
  createInterface({ input: child.stdout }).on('line', line => records.push(JSON.parse(line)));
  const waitFor = async predicate => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      assert.equal(child.exitCode, null, stderr);
      assert.equal(child.signalCode, null, stderr);
      assert.ok(Date.now() < deadline, stderr);
      await delay(10);
    }
    return predicate();
  };
  return { records, requests, exited, get stderr() { return stderr; }, get failure() { return failure; }, waitFor,
    async close() { child.stdin.end(); return exited; },
    async command(id, type, values = {}) {
      child.stdin.write(JSON.stringify({ id, type, ...values }) + '\n');
      return waitFor(() => records.find(record => record.type === 'response' && record.id === id));
    } };
}

for (const protocol of ['responses', 'chat-completions']) {
  test(`native Pi preserves custom model thinking levels through ${protocol}`, { timeout: 25000 }, async t => {
    const f = await native(t, { protocol, thinkingLevelMap: { high: null, xhigh: 'xhigh', medium: 'max' } });
    await f.waitFor(() => f.records.some(record => record.type === 'core_session_ready'));
    const state = await f.command('initial-state', 'core_session_get_state');
    assert.equal(state.data.configuration.thinkingLevel, 'xhigh');
    assert.ok(state.data.thinkingLevels.includes('medium'));
    assert.ok(!state.data.thinkingLevels.includes('high'));
    assert.equal((await f.command('first', 'prompt', { message: 'First turn.' })).success, true);
    await f.waitFor(() => f.records.filter(record => record.type === 'agent_settled').length === 1);
    assert.equal(f.requests.length, 1, JSON.stringify(f.records.filter(record => record.type === 'message_end')));
    assert.equal(protocol === 'responses' ? f.requests[0].reasoning.effort : f.requests[0].reasoning_effort, 'xhigh');

    const rejected = await f.command('unsupported', 'core_session_configure', { patch: { thinkingLevel: 'high', retry: { enabled: false } } });
    assert.equal(rejected.success, false);
    assert.equal(rejected.code, 'INVALID_CONTRACT');
    assert.match(rejected.error, /thinkingLevel.*high.*not supported/);
    const unchanged = (await f.command('unchanged-state', 'core_session_get_state')).data.configuration;
    assert.equal(unchanged.thinkingLevel, 'xhigh');
    assert.equal(unchanged.retry.enabled, true);
    assert.equal(f.requests.length, 1);

    const applied = await f.command('highest', 'core_session_configure', { patch: { thinkingLevel: 'medium' } });
    assert.equal(applied.success, true);
    assert.equal(applied.data.configuration.thinkingLevel, 'medium');
    assert.equal((await f.command('second', 'prompt', { message: 'Second turn.' })).success, true);
    await f.waitFor(() => f.records.filter(record => record.type === 'agent_settled').length === 2);
    assert.equal(protocol === 'responses' ? f.requests[1].reasoning.effort : f.requests[1].reasoning_effort, 'max');
    assert.equal(f.failure, undefined);
  });
}

for (const reasoning of [true, false]) {
  test(`unsupported startup thinking survives Host readiness and cleanup (reasoning=${reasoning})`, { timeout: 20000 }, async t => {
    const f = await native(t, { reasoning });
    const outputDir = await mkdtemp(join(tmpdir(), 'anyswarm-thinking-host-'));
    t.after(() => rm(outputDir, { recursive: true, force: true }));
    const manager = new ControlledManager();
    manager.agentRpc = async (_id, message) => ({ state: 'complete', response: await f.command(message.id, message.type), records: [] });
    let stopped = false;
    manager.stopAgent = async () => { await f.close(); stopped = true; return true; };
    const sandbox = createSandbox({ provider: { id: 'controlled-thinking', version: '1', capabilities: {},
      async preflight() {}, async prepareSandbox() {}, openManager: () => manager } });
    const runtime = await createRuntime({ sandbox, connection: { advertiseHost: '127.0.0.1', bindHost: '127.0.0.1' },
      models: { custom: { ...modelConfig(), capabilities: { ...capabilities, reasoning } } },
      profiles: { researcher: { model: 'custom', image: 'controlled', writable: true, services: {}, session: { thinkingLevel: 'xhigh' } } },
      services: new ServiceRegistry(), maxAgents: 1, outputDir });
    t.after(() => runtime.close());
    let agentId;
    await assert.rejects(runtime.spawn({ profile: 'researcher', requestId: 'unsupported-thinking' }), error => {
      assert.equal(error.code, 'INVALID_CONTRACT');
      assert.equal(error.operation, 'spawn');
      assert.equal(error.cleanup, 'pending');
      assert.equal(error.details[0].code, 'INVALID_CONTRACT');
      assert.match(error.details[0].message, /thinkingLevel.*xhigh.*not supported/);
      agentId = error.agentId;
      return true;
    });
    assert.equal((await runtime.stop(agentId)).cleanup, 'complete');
    assert.match((await runtime.get(agentId)).lastError.message, /thinkingLevel.*xhigh.*not supported/);
    assert.equal(stopped, true);
    assert.equal(f.records.some(record => record.type === 'core_session_ready'), false);
    assert.equal(f.requests.length, 0);
    assert.equal((await f.exited)[0], 1);
  });
}

test('omitted thinking retains nonreasoning defaults and dynamic unsupported requests do not change settings', { timeout: 20000 }, async t => {
  const f = await native(t, { reasoning: false, thinkingLevel: undefined });
  await f.waitFor(() => f.records.some(record => record.type === 'core_session_ready'));
  const state = (await f.command('state', 'core_session_get_state')).data;
  assert.equal(state.configuration.thinkingLevel, 'off');
  assert.deepEqual(state.thinkingLevels, ['off']);
  const result = await f.command('unsupported', 'core_session_configure', { patch: { thinkingLevel: 'low', retry: { enabled: false } } });
  assert.equal(result.success, false);
  assert.equal(result.code, 'INVALID_CONTRACT');
  assert.deepEqual((await f.command('unchanged', 'core_session_get_state')).data.configuration, state.configuration);
  assert.equal(f.requests.length, 0);
});
