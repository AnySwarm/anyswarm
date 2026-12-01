import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, rename } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

async function launch(mode: string, directory: string, port: number, runDirectory = '') {
  const child = fork(new URL('./fixtures/service-recovery-controller.js', import.meta.url), [mode, directory, runDirectory], {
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

for (const mode of ['recover', 'cleanup', 'missing-storage']) {
  test(`Service ${mode} retains original Run and storage after Controller SIGKILL`, { timeout: 15_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'anyswarm-service-recovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise<void>(resolve => reservation.close(() => resolve()));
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
