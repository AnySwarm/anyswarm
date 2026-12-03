import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, rename } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mcpService } from '../src/core/mcp-service.js';
import { processIdentity } from '../src/core/service-process.js';

async function launch(mode: string, directory: string, port: number, runDirectory = '', remoteUrl = '') {
  const child = fork(new URL('./fixtures/service-recovery-controller.js', import.meta.url), [mode, directory, runDirectory, remoteUrl], {
    env: { ...process.env, SERVICE_RECOVERY_PORT: String(port) }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr!.on('data', value => { stderr += value; });
  const result = await Promise.race([
    once(child, 'message').then(([value]) => value),
    once(child, 'exit').then(([code]) => { throw new Error(`Recovery controller exited ${code}: ${stderr}`); }),
  ]);
  if (result.error) { await kill(child); assert.fail(JSON.stringify(result.error)); }
  return { child, result };
}
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
}

async function availablePort() {
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  return port;
}

for (const mode of ['recover', 'cleanup', 'missing-storage']) {
  test(`Service ${mode} retains original Run and storage after Controller SIGKILL`, { timeout: 15_000 }, async t => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'anyswarm-service-recovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const port = await availablePort();
    const started = await launch('start', directory, port);
    t.after(() => kill(started.child));
    assert.deepEqual(started.result.health.rows, [{ text: 'survived-controller-crash' }]);
    await kill(started.child);
    if (mode === 'missing-storage') await rename(join(directory, 'board.sqlite'), join(directory, 'saved.sqlite'));
    const recovered = await launch(mode === 'cleanup' ? 'cleanup' : 'recover', directory, port, started.result.directory);
    t.after(() => kill(recovered.child));
    assert.equal(recovered.result.runId, started.result.runId);
    assert.equal(recovered.result.definition.storage.path, started.result.definition.storage.path);
    assert.equal(recovered.result.definition.instanceId, started.result.definition.instanceId);
    if (mode === 'missing-storage') {
      assert.equal(recovered.result.definition.state, 'blocked');
      assert.equal(recovered.result.close.cleanup, 'pending');
    } else {
      assert.equal(recovered.result.close.cleanup, 'complete');
      if (mode === 'recover') assert.deepEqual(recovered.result.health.rows, [{ text: 'survived-controller-crash' }]);
      else assert.equal(recovered.result.state, 'closing');
    }
  });
}

for (const mode of ['recover-mcp', 'cleanup-mcp']) {
  test(`Managed MCP ${mode} closes the original subprocess after Controller SIGKILL`, { timeout: 15_000 }, async t => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'anyswarm-mcp-recovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const port = await availablePort();
    const started = await launch('start-mcp', directory, port);
    t.after(() => kill(started.child));
    const original = started.result.mcp.resource;
    t.after(async () => {
      const current = await processIdentity(original.pid);
      if (current && current.startTime === original.startTime && current.bootId === original.bootId) process.kill(original.pid, 'SIGKILL');
    });
    assert.equal(started.result.mcp.state, 'ready');
    await kill(started.child);
    assert.deepEqual(await processIdentity(original.pid), original);
    if (mode === 'recover-mcp') {
      const { lifecycle } = mcpService({ command: process.execPath }).create();
      const mismatched = {
        runtimeId: started.result.runId, serviceId: 'mcp', runDirectory: started.result.directory,
        state: 'ready', signal: new AbortController().signal,
        resource: { ...original, startTime: '0' }, recordStorage() {}, recordResource() {},
      };
      await assert.rejects(lifecycle!.restore!(mismatched), /Managed process identity changed/);
      await assert.rejects(lifecycle!.stop(mismatched), /Managed process identity changed/);
      assert.deepEqual(await processIdentity(original.pid), original);
    }
    const recovered = await launch(mode, directory, port, started.result.directory);
    t.after(() => kill(recovered.child));
    assert.equal(recovered.result.runId, started.result.runId);
    assert.equal(recovered.result.mcp.instanceId, started.result.mcp.instanceId);
    assert.deepEqual(recovered.result.mcp.resource, original);
    assert.equal(recovered.result.mcp.state, 'blocked');
    assert.equal(recovered.result.mcp.error.code, 'SERVICE_NOT_READY');
    assert.deepEqual(recovered.result.mcpHealth, { status: 'disconnected' });
    assert.equal(recovered.result.close.cleanup, 'complete');
    assert.equal(await processIdentity(original.pid), undefined);
  });
}

test('static HTTP write uncertainty survives Controller loss and cleanup waits for trusted convergence', { timeout: 15_000 }, async t => {
  const { createServer: createHttpServer } = await import('node:http');
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'anyswarm-remote-write-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let writes = 0;
  let pending = true;
  const provider = createHttpServer((request, response) => {
    if (request.url === '/write') { writes++; request.resume(); request.socket.destroy(); }
    else { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ pending })); }
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise<void>(resolve => provider.close(() => resolve())));
  const remoteUrl = `http://127.0.0.1:${provider.address().port}`;
  const port = await availablePort();
  const started = await launch('start-remote', directory, port, '', remoteUrl);
  t.after(() => kill(started.child));
  assert.equal(started.result.remoteReply.meta.requestOutcome, 'unknown');
  assert.equal(writes, 1);
  await kill(started.child);
  const recovered = await launch('recover-remote', directory, port, started.result.directory, remoteUrl);
  t.after(() => kill(recovered.child));
  assert.equal(recovered.result.runId, started.result.runId);
  assert.equal(recovered.result.close.cleanup, 'pending');
  assert.ok(recovered.result.close.pending.some(entry => entry.kind === 'service' && entry.id === 'remote'));
  assert.equal(writes, 1);
  await kill(recovered.child);
  const changed = await launch('changed-http', directory, port, started.result.directory, remoteUrl);
  t.after(() => kill(changed.child));
  assert.equal(changed.result.remoteDefinition.state, 'blocked');
  assert.equal(changed.result.close.cleanup, 'pending');
  await kill(changed.child);
  pending = false;
  const cleanup = await launch('cleanup', directory, port, started.result.directory, remoteUrl);
  t.after(() => kill(cleanup.child));
  assert.equal(cleanup.result.state, 'closing');
  assert.equal(cleanup.result.close.cleanup, 'complete');
  assert.equal(writes, 1);
});
