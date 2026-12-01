import { registerHooks } from 'node:module';
import { access } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './sandbox/opensandbox-backend.js' && context.parentURL?.endsWith('/src/core/index.js')) {
    return { url: new URL('./service-recovery-backend.js', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createRuntime, recoverRuntime, ServiceRegistry, httpService, mcpService } = await import('@anyswarm/anyswarm');
hooks.deregister();
const [mode, directory, runDirectory, remoteUrl] = process.argv.slice(2);
let database: DatabaseSync | undefined;
const services = new ServiceRegistry();
if (mode.endsWith('-mcp')) {
  services.register('mcp', mcpService({ command: process.execPath, args: ['--input-type=module', '-e', `
    import { createInterface } from 'node:readline';
    setInterval(() => {}, 1000);
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === 'initialize'
        ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Recovery MCP', version: '1' } }
        : method === 'tools/list' ? { tools: [{ name: 'read', inputSchema: { type: 'object' } }] } : {};
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    }
  `] }));
}
services.register('board', {
  provider: 'in-process', interface: { description: 'Persistent recovery fixture', operations: { list: { description: 'Read confirmed rows' } } },
  create() { return {
    adapter: { invoke() { return database!.prepare('SELECT text FROM entries ORDER BY rowid').all(); } },
    lifecycle: {
      ownership: 'managed', implementationId: 'recovery-board-v1',
      async prepare(context) {
        const path = context.storage?.path ?? join(directory, 'board.sqlite');
        context.recordStorage({ id: 'board-data', path, format: 'sqlite-v1' });
        const present = existsSync(path);
        database = new DatabaseSync(path);
        database.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS entries(text TEXT)');
        if (!present) database.prepare('INSERT INTO entries VALUES (?)').run('survived-controller-crash');
        context.recordResource({ database: path });
      },
      async ready() { return !!database; },
      async health() { return { rows: database!.prepare('SELECT text FROM entries').all().map(row => ({ text: row.text })) }; },
      async stop() { database?.close(); database = undefined; },
      async restore(context) {
        if (!context.storage || context.storage.format !== 'sqlite-v1') return 'blocked';
        try { await access(context.storage.path); } catch { return 'blocked'; }
        database = new DatabaseSync(context.storage.path);
        return 'ready';
      },
    },
  }; },
});
if (remoteUrl) {
  const definition = httpService({ description: 'Remote writes', operations: { publish: { description: 'Commit data', timeoutMs: 1000 } } }, {
    url: remoteUrl, recoveryIdentity: { routes: mode === 'changed-http' ? 'publish-v2' : 'publish-v1' }, operations: { publish: () => ({ path: '/write', method: 'POST', body: {} }) },
  });
  services.register('remote', { ...definition, create() {
    const provider = definition.create();
    return { ...provider, adapter: { ...provider.adapter,
      async confirmQuiescent() { return !(await (await fetch(remoteUrl + '/pending')).json()).pending; },
    } };
  } });
}
const options = {
  sandbox: {}, services, profiles: { worker: { model: 'default', image: 'test', writable: true, services: remoteUrl ? { remote: ['publish'] } : {} } },
  maxAgents: 1, outputDir: directory,
  persistence: { deploymentId: 'service-recovery', contract: 'service-recovery-v1' },
};
try {
  const runtime = mode.startsWith('start') ? await createRuntime(options)
    : await recoverRuntime({ ...options, runDirectory, cleanupOnly: mode.startsWith('cleanup') });
  let remoteReply;
  if (mode === 'start-remote') {
    const { transport } = await import('./core-agent-service-backend.js');
    const worker = await runtime.spawn({ profile: 'worker', requestId: 'remote-writer' });
    const { secretEnvironment } = transport.spawns.get(worker.id).credentials;
    const url = new URL(transport.url + '/call'); url.hostname = '127.0.0.1';
    remoteReply = await (await fetch(url, { method: 'POST',
      headers: { authorization: `Bearer ${secretEnvironment.ANYSWARM_BRIDGE_TOKEN}` },
      body: JSON.stringify({ service_id: 'remote', operation: 'publish', operation_id: 'unknown-write', payload: {} }),
    })).json();
    await runtime.stop(worker.id, { timeoutMs: 1000 });
  }
  const definition = runtime.services.get('board');
  const health = definition?.state === 'ready' ? await runtime.services.health('board') : undefined;
  const mcp = runtime.services.get('mcp');
  const mcpHealth = mcp && await runtime.services.health('mcp');
  const result = { remoteReply, remoteDefinition: runtime.services.get('remote'), runId: runtime.id, directory: join(directory, runtime.id), state: runtime.state, definition, health, mcp, mcpHealth,
    ...(!mode.startsWith('start') ? { close: await runtime.close({ timeoutMs: 1_000 }) } : {}) };
  process.send?.(result);
  if (mode.startsWith('start')) setInterval(() => {}, 1000);
} catch (error) { process.send?.({ error: { code: error.code, message: error.message, details: error.details } }); }
