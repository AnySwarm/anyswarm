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
const { createRuntime, recoverRuntime, ServiceRegistry } = await import('@luna-shi/anyswarm');
hooks.deregister();
const [mode, directory, runDirectory] = process.argv.slice(2);
let database: DatabaseSync | undefined;
const services = new ServiceRegistry();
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
const options = {
  sandbox: {}, services, profiles: { worker: { model: 'default', image: 'test', writable: true, services: {} } },
  maxAgents: 1, outputDir: directory,
  persistence: { deploymentId: 'service-recovery', contract: 'service-recovery-v1' },
};
try {
  const runtime = mode === 'start' ? await createRuntime(options)
    : await recoverRuntime({ ...options, runDirectory, cleanupOnly: mode === 'cleanup' });
  const definition = runtime.services.get('board');
  const health = definition?.state === 'ready' ? await runtime.services.health('board') : undefined;
  const result = { runId: runtime.id, directory: join(directory, runtime.id), state: runtime.state, definition, health,
    ...(mode !== 'start' ? { close: await runtime.close({ timeoutMs: 1_000 }) } : {}) };
  process.send?.(result);
  if (mode === 'start') setInterval(() => {}, 1000);
} catch (error) { process.send?.({ error: { code: error.code, message: error.message, details: error.details } }); }
