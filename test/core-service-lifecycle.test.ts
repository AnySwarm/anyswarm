import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transport } from './fixtures/core-agent-service-backend.js';

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./fixtures/core-agent-service-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createRuntime, ServiceRegistry } = await import('@anyswarm/anyswarm');
hooks.deregister();

test('Runtime prepares one managed Service, preserves storage across stop/start, and releases it on close', async t => {
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-life-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  let running = false;
  let generation = 0;
  const entries = ['committed'];
  services.register('board', { provider: 'in-process', interface: { description: 'Board', operations: { list: { description: 'Read rows' } } }, create: () => ({ adapter: { invoke: () => entries }, lifecycle: {
    ownership: 'managed', implementationId: 'board-v1',
    storage: { id: 'board-data', path: directory, format: 'v1' },
    async prepare(context) { running = true; context.recordResource({ generation: ++generation }); },
    async ready() { return running; },
    async health() { return { running }; },
    async stop() { running = false; },
  } }) });
  const runtime = await createRuntime({ sandbox: {}, services, profiles: { worker: { model: 'default', image: 'test', writable: true, services: {} } }, maxAgents: 1, outputDir: directory });
  t.after(() => runtime.close({ timeoutMs: 1000 }));
  assert.equal(runtime.services.get('board').state, 'ready');
  assert.equal(runtime.services.get('board').ownership, 'managed');
  assert.deepEqual(await runtime.services.health('board'), { running: true });
  const stopped = await runtime.services.stop({ serviceId: 'board', requestId: 'stop' });
  assert.equal(stopped.state, 'stopped');
  assert.equal(running, false);
  const restarted = await runtime.services.start({ serviceId: 'board', requestId: 'start' });
  assert.equal(restarted.state, 'ready');
  assert.deepEqual(restarted.resource, { generation: 2 });
  assert.equal((await runtime.services.stop({ serviceId: 'board', requestId: 'stop' })).state, 'stopped');
  assert.equal(runtime.services.get('board').state, 'ready');
  assert.equal(running, true);
  assert.deepEqual(entries, ['committed']);
  assert.equal((await runtime.close()).cleanup, 'complete');
  assert.equal(running, false);
});

test('Runtime close confirms a managed process that exits during a /proc stat read', {
  skip: process.platform !== 'linux',
}, async t => {
  const { managedProcessLifecycle } = await import('@anyswarm/anyswarm');
  transport.reset();
  const outputDir = await mkdtemp(join(tmpdir(), 'anyswarm-service-process-exit-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  services.register('process', {
    provider: 'in-process', interface: { description: 'Managed process', operations: { read: { description: 'Read process data' } } },
    create: () => ({
      adapter: { invoke: () => null },
      lifecycle: managedProcessLifecycle({
        implementationId: 'process-exit', command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        async ready() { return true; },
      }),
    }),
  });
  const runtime = await createRuntime({
    sandbox: {}, services, outputDir, maxAgents: 1,
    profiles: { worker: { model: 'default', image: 'test', writable: false, services: {} } },
  });
  const pid = runtime.services.get('process').resource.pid;
  const stat = `/proc/${pid}/stat`;
  const openedStat = await fs.open(stat, 'r');
  const readFile = fs.readFile;
  let reads = 0;
  let observed;
  const timing = t.mock.method(fs, 'readFile', async (...args) => {
    if (args[0] !== stat || ++reads === 1) return readFile(...args);
    // Runtime has sent SIGTERM. Hold the read until Node has reaped the child.
    for (let attempt = 0; attempt < 100; attempt++) {
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    try { return await openedStat.readFile('utf8'); }
    catch (error) { observed = error.code; throw error; }
  });
  syncBuiltinESMExports();
  try {
    const close = await runtime.close();
    assert.equal(observed, 'ESRCH');
    assert.equal(close.cleanup, 'complete');
    assert.deepEqual(close.pending, []);
  } finally {
    timing.mock.restore();
    syncBuiltinESMExports();
    await openedStat.close();
    await runtime.close();
  }
});

test('managed process crash preserves committed data and restart uses the original storage', async t => {
  const { managedProcessLifecycle } = await import('../src/core/service-process.js');
  const { readFile } = await import('node:fs/promises');
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-process-'));
  const storagePath = join(directory, 'committed.json');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  const lifecycle = managedProcessLifecycle({
    implementationId: 'durable-process-v1', command: process.execPath,
    args: ['--input-type=module', '-e', `import {existsSync, writeFileSync} from 'node:fs';
      if (!existsSync(process.argv[1])) writeFileSync(process.argv[1], '["committed"]', {flush:true});
      setInterval(() => {}, 1000);`, storagePath],
    storage: { id: 'process-state', path: storagePath, format: 'json-v1' },
    async ready() {
      for (let attempt = 0; attempt < 100; attempt++) {
        try { return JSON.parse(await readFile(storagePath, 'utf8'))[0] === 'committed'; }
        catch { await new Promise(resolve => setTimeout(resolve, 10)); }
      }
      return false;
    },
    async health(context) { return { pid: context.resource.pid }; },
  });
  services.register('board', { provider: 'in-process', interface: { description: 'Board', operations: { list: { description: 'Read rows' } } }, create: () => ({ adapter: { async invoke() { return JSON.parse(await readFile(storagePath, 'utf8')); } }, lifecycle }) });
  const runtime = await createRuntime({ sandbox: {}, services,
    profiles: { worker: { model: 'default', image: 'test', writable: true, services: { board: ['list'] } } },
    maxAgents: 2, outputDir: directory,
  });
  t.after(() => runtime.close());
  const initial = runtime.services.get('board');
  const pid = initial.resource.pid;
  process.kill(pid, 'SIGKILL');
  for (let attempt = 0; attempt < 100; attempt++) {
    try { process.kill(pid, 0); await new Promise(resolve => setTimeout(resolve, 10)); }
    catch { break; }
  }
  const restarted = await runtime.services.restart({ serviceId: 'board', requestId: 'after-crash' });
  assert.equal(restarted.state, 'ready');
  assert.equal(restarted.storage.path, storagePath);
  assert.notEqual(restarted.resource.pid, pid);
  const agent = await runtime.spawn({ profile: 'worker', requestId: 'reader' });
  const { secretEnvironment } = transport.spawns.get(agent.id).credentials;
  const response = await fetch(transport.url + '/call', {
    method: 'POST', headers: { authorization: `Bearer ${secretEnvironment.ANYSWARM_BRIDGE_TOKEN}` },
    body: JSON.stringify({ service_id: 'board', operation: 'list', operation_id: 'read-committed', payload: {} }),
  });
  assert.deepEqual((await response.json()).result, ['committed']);
  const finalPid = runtime.services.get('board').resource.pid;
  const closed = await runtime.close();
  assert.equal(closed.cleanup, 'complete');
  for (let attempt = 0; attempt < 100; attempt++) {
    try { process.kill(finalPid, 0); await new Promise(resolve => setTimeout(resolve, 10)); }
    catch { break; }
  }
  assert.throws(() => process.kill(finalPid, 0), { code: 'ESRCH' });
  assert.equal(JSON.parse(await readFile(storagePath, 'utf8'))[0], 'committed');
});

test('Service readiness failure retains ownership evidence and releases the created instance', async t => {
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-not-ready-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let running = false;
  const services = new ServiceRegistry();
  services.register('board', {
    provider: 'in-process', interface: { description: 'Board', operations: { list: { description: 'Read' } } },
    create: () => ({ adapter: { invoke() { throw new Error('unready business call'); } }, lifecycle: {
      ownership: 'managed', implementationId: 'unready-v1',
      async prepare(context) { running = true; context.recordResource({ handle: 'created-instance' }); },
      async ready() { return false; },
      async stop(context) { assert.deepEqual(context.resource, { handle: 'created-instance' }); running = false; },
    } }),
  });
  await assert.rejects(createRuntime({ sandbox: {}, services,
    profiles: { worker: { model: 'default', image: 'test', writable: true, services: {} } }, maxAgents: 1, outputDir: directory,
  }), error => {
    assert.equal(error.code, 'NOT_READY');
    assert.equal(error.cleanup, 'complete');
    assert.ok(error.reportPath);
    return true;
  });
  assert.equal(running, false);
});

test('closing an attached process disconnects the client and leaves the upstream process running', async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const upstream = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await once(upstream, 'spawn');
  t.after(async () => { const exited = once(upstream, 'exit'); upstream.kill('SIGKILL'); await exited; });
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-attached-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let connected = false;
  const services = new ServiceRegistry();
  services.register('board', {
    provider: 'http', interface: { description: 'Board', operations: { list: { description: 'Read' } } },
    create: () => ({ adapter: { invoke: () => [] }, lifecycle: {
      ownership: 'attached', implementationId: 'attached-v1',
      async prepare(context) { connected = true; context.recordResource({ upstreamPid: upstream.pid }); },
      async stop() { connected = false; },
    } }),
  });
  const runtime = await createRuntime({ sandbox: {}, services,
    profiles: { worker: { model: 'default', image: 'test', writable: true, services: {} } }, maxAgents: 1, outputDir: directory,
  });
  assert.equal(runtime.services.get('board').ownership, 'attached');
  assert.equal(connected, true);
  assert.equal((await runtime.close()).cleanup, 'complete');
  assert.equal(connected, false);
  assert.doesNotThrow(() => process.kill(upstream.pid, 0));
});

test('managed MCP stdio updates the live directory and requires a new grant for a reintroduced tool', async t => {
  const { mcpService } = await import('../src/core/mcp-service.js');
  const { setTimeout: pause } = await import('node:timers/promises');
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-mcp-stdio-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  services.register('mcp', mcpService({
    command: process.execPath,
    args: ['--input-type=module', '-e', `
      import { createInterface } from 'node:readline';
      let existing = true;
      const send = fields => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...fields}) + '\\n');
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        if (method === 'initialize') {
          send({id, result: { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 'Test Board', version: '1' } } });
        } else if (method === 'tools/list') {
          const operations = existing ? ['Toggle', 'Board.Read'] : ['Toggle', 'Board.New'];
          send({id, result: { tools: operations.map(name => ({ name, inputSchema: { type: 'object', properties: {}, additionalProperties: false } })) }});
        } else if (method === 'tools/call') {
          send({id, result: { content: [{ type: 'text', text: params.name }], structuredContent: { operation: params.name } }});
          if (params.name === 'Toggle') {
            existing = !existing;
            send({method: 'notifications/tools/list_changed'});
          }
        } else {
          send({id, result: {}});
        }
      }
    `],
  }));
  const runtime = await createRuntime({ sandbox: {}, services, profiles: {
    worker: { model: 'default', image: 'test', writable: false, services: { mcp: ['board_read', 'toggle'] } },
  }, maxAgents: 1, outputDir: directory });
  t.after(() => runtime.close());
  const pid = runtime.services.get('mcp').resource.pid;
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  assert.deepEqual(await runtime.services.health('mcp'), { status: 'ready' });
  const agent = await runtime.spawn({ profile: 'worker', requestId: 'mcp-worker' });
  const { secretEnvironment } = transport.spawns.get(agent.id).credentials;
  let sequence = 0;
  const call = async operation => (await fetch(transport.url + '/call', {
    method: 'POST', headers: { authorization: 'Bearer ' + secretEnvironment.ANYSWARM_BRIDGE_TOKEN },
    body: JSON.stringify({ service_id: 'mcp', operation, operation_id: 'mcp-' + ++sequence, payload: {} }),
  })).json();
  const waitForOperation = async expected => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (runtime.services.get('mcp').manifest.capabilities.some(capability => capability.operation === expected)) return;
      await pause(25);
    }
    assert.fail('MCP directory never published ' + expected);
  };
  assert.deepEqual((await call('board_read')).result, { operation: 'Board.Read' });
  assert.equal((await call('toggle')).ok, true);
  await waitForOperation('board_new');
  assert.equal((await call('board_read')).meta.requestOutcome, 'not_executed');
  assert.equal((await call('board_new')).meta.requestOutcome, 'not_executed');
  assert.equal((await call('toggle')).ok, true);
  await waitForOperation('board_read');
  assert.equal((await call('board_read')).meta.requestOutcome, 'not_executed');
  await runtime.access.grant({ agentId: agent.id, serviceId: 'mcp', operations: ['board_read'], requestId: 'mcp-regrant' });
  assert.deepEqual((await call('board_read')).result, { operation: 'Board.Read' });
  assert.equal((await runtime.close()).cleanup, 'complete');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('managed process identity captures executable arguments and effective environment immutably', async () => {
  const { managedProcessLifecycle } = await import('../src/core/service-process.js');
  const args = ['-e', 'setInterval(() => {}, 1000)'];
  const configuration = { implementationId: 'same-provider', command: process.execPath, args,
    env: { SERVICE_MODE: 'first' }, async ready() { return true; } };
  const first = managedProcessLifecycle(configuration);
  assert.equal(managedProcessLifecycle(configuration).configurationFingerprint, first.configurationFingerprint);
  assert.notEqual(managedProcessLifecycle({ ...configuration, args: ['different'] }).configurationFingerprint, first.configurationFingerprint);
  assert.notEqual(managedProcessLifecycle({ ...configuration, env: { SERVICE_MODE: 'second' } }).configurationFingerprint, first.configurationFingerprint);
  args.push('caller-mutated');
  assert.notEqual(managedProcessLifecycle(configuration).configurationFingerprint, first.configurationFingerprint);
});
