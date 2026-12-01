import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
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
const { createRuntime, ServiceRegistry } = await import('@luna-shi/anyswarm');
hooks.deregister();

const manifest = {
  id: 'board', title: 'Board', purpose: 'Persistent board', provider_version: '1', contract_version: '2',
  endpoint: { transport: 'in-process' }, capabilities: [{
    name: 'list', operation: 'list', description: 'Read entries', side_effect: 'read', idempotent: true,
    help: { when: 'Reading entries' }, input_schema: { type: 'object' }, output_schema: {}, errors: [],
  }],
};

test('Runtime prepares one managed Service, preserves storage across stop/start, and releases it on close', async t => {
  transport.reset();
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-life-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const services = new ServiceRegistry();
  let running = false;
  let generation = 0;
  const entries = ['committed'];
  services.registerService({ manifest, adapter: { invoke: () => entries }, lifecycle: {
    ownership: 'managed', implementationId: 'board-v1',
    storage: { id: 'board-data', path: directory, format: 'v1' },
    async prepare(context) { running = true; context.recordResource({ generation: ++generation }); },
    async ready() { return running; },
    async health() { return { running }; },
    async stop() { running = false; },
  } });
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
  services.registerService({ manifest, adapter: { async invoke() { return JSON.parse(await readFile(storagePath, 'utf8')); } }, lifecycle });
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
