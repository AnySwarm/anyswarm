import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ownedContainers } from './fixtures/core-runtime-containers.js';
import { streamResponse } from './fixtures/core-controlled-upstream.js';
import { createNativeEvidenceDirectory, installNativeNotesExample } from './fixtures/notes-installed-package.js';

for (const executor of ['pi', 'codex'] as const) test(`installed RPC steers, interrupts and stops a nested native ${executor} Agent`, {
  skip: process.env.ANYSWARM_OWNER_CONTROLS_NATIVE !== executor && 'Requires a frozen candidate archive and local Worker',
  timeout: 145_000,
}, async t => {
  const image = process.env.ANYSWARM_CORE_TEST_IMAGE;
  const version = process.env.ANYSWARM_OWNER_CONTROLS_EXECUTOR_VERSION;
  assert.match(image ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.ok(version && process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE && process.env.ANYSWARM_HARNESS_SESSION_SANDBOX_CONFIG);
  const settings = JSON.parse(await readFile(process.env.ANYSWARM_HARNESS_SESSION_SANDBOX_CONFIG, 'utf8'));
  const evidence = await createNativeEvidenceDirectory(`owner-controls-${executor}`);
  const installed = await installNativeNotesExample();
  t.after(installed.close);
  const sdk = await import(pathToFileURL(join(installed.directory, 'node_modules/@anyswarm/core/dist/src/core/index.js')).href);
  const cwd = join(installed.directory, 'project');
  await mkdir(cwd);
  const model = executor === 'pi' ? 'k3' : 'gpt-5.4';
  const deepStarted = Promise.withResolvers<void>();
  const beginSteer = Promise.withResolvers<void>();
  const activeCorrection = Promise.withResolvers<void>();
  const siblingStarted = Promise.withResolvers<void>();
  const releaseSibling = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const finishHeld = Promise.withResolvers<void>();
  const parentObserved = Promise.withResolvers<void>();
  const parentNotices = new Set<string>();
  let requestCount = 0;
  let upstreamFailure: unknown;
  let correctionCount = 0;
  function text(id: string, value: string) {
    return { type: 'message', id, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: value, annotations: [] }] };
  }
  function tool(id: string, command: string) {
    return { type: 'function_call', id: 'fc_' + id, call_id: id,
      ...(executor === 'pi' ? { name: 'bash', arguments: JSON.stringify({ command, timeout: 30 }) } :
        { name: 'exec_command', arguments: JSON.stringify({ cmd: command, yield_time_ms: 10000, max_output_tokens: 4096 }) }) };
  }
  const delegate = (name: string, marker: string) => tool('spawn-' + name,
    `swarm collaboration spawn_agent --task-name ${name} --message ${marker} --fork-turns none --request-id native-${name}`);
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/responses');
      const ordinal = ++requestCount;
      assert.ok(ordinal <= 40);
      const chunks = [];
      let size = 0;
      for await (const bytes of request) { size += bytes.length; assert.ok(size <= 2 * 1024 * 1024); chunks.push(bytes); }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const users = body.input.filter(item => item.role === 'user').flatMap(item => item.content ?? [])
        .map(part => typeof part === 'string' ? part : part.text ?? '').join('\n');
      const called = id => body.input.some(item => item.type === 'function_call_output' && item.call_id === id);
      let item;
      if (users.includes('NATIVE_DEEP_RESUME')) {
        resumed.resolve();
        await finishHeld.promise;
        item = text('resume', 'RESUMED');
      } else if (users.includes('NATIVE_DEEP_STEER')) {
        correctionCount++;
        activeCorrection.resolve();
        await finishHeld.promise;
        item = text('correction', 'CORRECTED');
      } else if (users.includes('NATIVE_DEEP_INITIAL')) {
        deepStarted.resolve();
        await beginSteer.promise;
        item = called('deep-boundary') ? text('deep-idle', 'DEEP_IDLE') : tool('deep-boundary', 'printf NATIVE_DEEP_TOOL');
      } else if (users.includes('NATIVE_SIBLING')) {
        siblingStarted.resolve();
        await releaseSibling.promise;
        item = text('sibling', 'SIBLING_COMPLETED');
      } else if (users.includes('NATIVE_PARENT')) {
        for (const operation of ['steer', 'interrupt', 'stop']) {
          if (users.includes(`user-${operation}: the Run owner`)) parentNotices.add(operation);
        }
        if (users.includes('NATIVE_PARENT_OBSERVE')) parentObserved.resolve();
        item = called('spawn-deep') ? text('parent', 'PARENT_READY') : delegate('deep', 'NATIVE_DEEP_INITIAL');
      } else if (!called('spawn-parent')) {
        item = delegate('parent', 'NATIVE_PARENT');
      } else if (!called('spawn-sibling')) {
        item = delegate('sibling', 'NATIVE_SIBLING');
      } else {
        item = text('root', 'ROOT_READY');
      }
      if (response.destroyed) return;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streamResponse(model, ordinal, item));
    } catch (error) {
      upstreamFailure ??= error;
      response.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/responses`;
  const config = {
    image, executor: { kind: executor, version },
    sandbox: {
      lifecycleBaseUrl: settings.endpoint, commandTimeoutMs: 15000, isolation: { network: 'api' },
      resourceLimits: { cpu: '1', memory: '1Gi' },
    },
    connection: { advertiseHost: settings.advertiseHost, modelGateway: { maxRequests: 40, requestTimeoutMs: 30_000 } },
    models: { default: { provider: executor === 'pi' ? 'kimi_proxy' : 'openai', model, upstream: { url: endpoint, headers: {} } } },
    workTimeoutMs: 100_000, closeTimeoutMs: 25_000, maxAgents: 4, maxDepth: 2,
  };
  const configPath = join(evidence, 'config.ts');
  await writeFile(configPath, `const config = ${JSON.stringify(config)};\nexport default { ...config, sandbox: { ...config.sandbox, apiKey: process.env.ANYSWARM_TEST_PROVIDER_KEY } };\n`, { mode: 0o600 });
  const child = spawn(join(installed.directory, 'node_modules/.bin/anyswarm'), ['--harness', 'subagents', '--mode', 'rpc',
    '--lifetime', 'interactive', '--config', configPath, '--output-dir', join(evidence, 'runs')], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...installed.env, ANYSWARM_TEST_PROVIDER_KEY: settings.apiKey },
  });
  child.stderr.resume();
  const exited = once(child, 'close');
  const session = new sdk.HarnessRpcClient(child, { timeoutMs: 12000 });
  const seen = [];
  let unsubscribe: (() => void) | undefined;
  let runtimeId: string | undefined;
  try {
    await session.ready;
    unsubscribe = session.onEvent(event => seen.push(event));
    await session.start({ cwd, prompt: 'NATIVE_ROOT' }, { requestId: 'root-start' });
    const wait = async (label, condition, limit = 18_000) => {
      const end = Date.now() + limit;
      while (Date.now() < end) {
        if (upstreamFailure) throw upstreamFailure;
        const finished = seen.find(event => event.type === 'result');
        if (finished) assert.fail('Run ended before ' + label + ': ' + JSON.stringify(finished.result.failure ?? finished.result.result?.businessFailure));
        const value = await condition();
        if (value) return value;
        await delay(30);
      }
      assert.fail('Timed out waiting for ' + label);
    };
    const runtime = await wait('Runtime registration', async () => (await session.services.list())
      .find(service => service.name === 'collaboration' && service.supported), 25000);
    runtimeId = runtime.runtimeId;
    const team = async () => {
      const snap = await session.services.read(runtimeId, 'collaboration');
      assert.equal(snap.status, 'available');
      return snap.state.members;
    };
    const member = async path => (await team()).find(item => item.path === path)?.agentId;
    const deep = await wait('nested Agent', () => member('/root/parent/deep'), 30000);
    const parent = await wait('parent Agent', () => member('/root/parent'));
    const sibling = await wait('sibling Agent', () => member('/root/sibling'), 30000);
    await wait('nested and sibling native model requests', async () =>
      await Promise.race([Promise.all([deepStarted.promise, siblingStarted.promise]).then(() => true), delay(100, false)]));
    const unpack = receipt => receipt.core ?? receipt;
    const steer = { requestId: 'owner-steer-deep', mode: 'steer', wakeIfIdle: false };
    const steered = await session.agents.send(deep, 'NATIVE_DEEP_STEER', steer);
    assert.equal(unpack(steered).status, 'accepted');
    assert.deepEqual(await session.agents.send(deep, 'NATIVE_DEEP_STEER', steer), steered);
    beginSteer.resolve();
    await wait('steering in native model input', async () => await Promise.race([activeCorrection.promise.then(() => true), delay(100, false)]));
    const interrupt = await session.agents.interrupt(deep, { requestId: 'owner-interrupt-deep' });
    assert.equal(unpack(interrupt).status, 'interrupted');
    assert.deepEqual(await session.agents.interrupt(deep, { requestId: 'owner-interrupt-deep' }), interrupt);
    assert.equal(interrupt.harnessEffects.target, '/root/parent/deep');
    assert.ok((await team()).some(row => row.agentId === deep && row.lastOutcome === 'interrupted'));
    const restarted = await session.agents.send(deep, 'NATIVE_DEEP_RESUME', { requestId: 'owner-resume-deep', mode: 'steer' });
    assert.equal(unpack(restarted).status, 'accepted');
    await wait('explicit resume on original Agent', async () => await Promise.race([resumed.promise.then(() => true), delay(100, false)]));
    const stopped = await session.agents.stop(deep, { requestId: 'owner-stop-deep' });
    assert.equal(unpack(stopped).execution, 'stopped');
    assert.equal(unpack(stopped).cleanup, 'complete');
    assert.deepEqual(await session.agents.stop(deep, { requestId: 'owner-stop-deep' }), stopped);
    await assert.rejects(session.agents.send(deep, 'NO_RESTART', { requestId: 'invalid-restart', mode: 'steer' }), { code: 'SESSION_UNAVAILABLE' });
    releaseSibling.resolve();
    await wait('unrelated sibling result', () => seen.find(row => row.type === 'event' && row.event?.event?.type === 'settled' &&
      row.event.event.agentId === sibling && row.event.event.output === 'SIBLING_COMPLETED'));
    assert.equal(correctionCount, 1);
    await wait('parent idle', async () => (await session.getState()).agents.some(row => row.id === parent && row.status === 'idle'));
    const parentInput = await session.agents.send(parent, 'NATIVE_PARENT_OBSERVE', { requestId: 'parent-observe', mode: 'steer' });
    assert.equal(unpack(parentInput).status, 'accepted');
    await wait('native parent receives notices', async () => await Promise.race([parentObserved.promise.then(() => true), delay(100, false)]));
    assert.deepEqual([...parentNotices].sort(), ['interrupt', 'steer', 'stop']);
    await session.stop({ requestId: 'owner-stop-run' });
    assert.equal((await session.completion).cleanup.status, 'complete');
    await exited;
    assert.deepEqual(await ownedContainers(runtimeId), []);
    await writeFile(join(evidence, 'acceptance.json'), JSON.stringify({
      package: installed.metadata, image, executor, version, runtimeId, requestCount,
      steeringConsumed: true, sameAgentResumed: true, parentNotices: [...parentNotices].sort(), siblingCompleted: true, cleanup: 'complete',
    }) + '\n', { mode: 0o600 });
  } finally {
    unsubscribe?.();
    beginSteer.resolve();
    releaseSibling.resolve();
    finishHeld.resolve();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await exited;
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (runtimeId) assert.deepEqual(await ownedContainers(runtimeId), []);
  }
});
