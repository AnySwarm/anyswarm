import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

async function launch(mode: string, directory: string, runDirectory = '') {
  const child = fork(new URL('./controller.js', import.meta.url), [mode, directory, runDirectory], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const signal = AbortSignal.timeout(30000);
  try {
    const [result] = await Promise.race([
      once(child, 'message', { signal }),
      once(child, 'exit', { signal }).then(([code]) => { throw new Error(`Controller exited before receipt, code ${code}`); }),
    ]);
    if (result.error) throw new Error(JSON.stringify(result.error));
    return { child, result };
  } catch (error) {
    await kill(child);
    throw error;
  }
}

async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function running(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const directory = resolve(process.env.DEMO_STORAGE_DIR ?? './runs');
for (const mode of ['recover', 'cleanup']) {
  const started = await launch('hold', directory);
  const { mcp, process: managed } = started.result;
  let cleanupComplete = false;
  try {
    await kill(started.child);
    assert.equal(await running(mcp.resource.pid), true);
    assert.equal(await running(managed.resource.pid), true);
    const recovered = await launch(mode, directory, started.result.runDirectory);
    try {
      cleanupComplete = recovered.result.close.cleanup === 'complete';
      assert.equal(recovered.result.runtimeId, started.result.runtimeId);
      assert.equal(recovered.result.mcp.instanceId, mcp.instanceId);
      assert.equal(recovered.result.process.instanceId, managed.instanceId);
      assert.deepEqual(recovered.result.mcp.resource, mcp.resource);
      assert.deepEqual(recovered.result.process.storage, managed.storage);
      assert.equal(recovered.result.mcp.state, 'blocked');
      assert.equal(recovered.result.close.cleanup, 'complete');
      assert.equal(await running(mcp.resource.pid), false);
      assert.equal(await running(managed.resource.pid), false);
      assert.equal(JSON.parse(await readFile(managed.storage.path, 'utf8')).message, 'A committed process finding');
      console.log(JSON.stringify({ mode, verified: true, runtimeId: recovered.result.runtimeId,
        mcpAfterRecovery: recovered.result.mcp.state, processAfterRecovery: recovered.result.process.state,
        originalMcpStopped: true, originalProcessStopped: true, storageRetained: true,
        close: recovered.result.close, reportPath: recovered.result.close.reportPath }));
    } finally {
      await kill(recovered.child);
    }
  } finally {
    await kill(started.child);
    if (!cleanupComplete) {
      const cleanup = await launch('cleanup', directory, started.result.runDirectory);
      try {
        console.log(JSON.stringify({ recoveryAfterFailure: true, close: cleanup.result.close }));
        assert.equal(cleanup.result.close.cleanup, 'complete');
      } finally {
        await kill(cleanup.child);
      }
    }
  }
}
