import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRuntime } from '@anyswarm/anyswarm';
import { hostOptions } from './host.js';
import { findingsProcessService, readProcess } from './service.js';

const directory = resolve(process.env.DEMO_STORAGE_DIR ?? './runs');
await mkdir(directory, { recursive: true, mode: 0o700 });
const processUrl = `http://127.0.0.1:${process.env.DEMO_PROCESS_PORT ?? 8897}`;
const attachedPort = process.env.DEMO_ATTACHED_PORT ?? '8899';
const attachedUrl = `http://127.0.0.1:${attachedPort}`;
const attached = fork(new URL('./process-server.js', import.meta.url), [resolve(directory, 'attached.json'), attachedPort], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
try {
  const readiness = AbortSignal.timeout(10000);
  await once(attached, 'message', { signal: readiness });
  const options = hostOptions(directory, processUrl);
  options.services.register('attached', findingsProcessService(attachedUrl));
  const runtime = await createRuntime(options);
  let close;
  let original;
  let restarted;
  try {
    assert.equal(runtime.services.get('findings')?.ownership, 'managed');
    assert.equal(runtime.services.get('attached')?.ownership, 'attached');
    assert.deepEqual(await runtime.services.health('findings'), { status: 'ready' });
    original = await readProcess(processUrl);
    assert.equal((await runtime.services.stop({ serviceId: 'process', requestId: 'stop' })).state, 'stopped');
    await assert.rejects(readProcess(processUrl));
    assert.equal((await runtime.services.start({ serviceId: 'process', requestId: 'start' })).state, 'ready');
    restarted = await readProcess(processUrl);
    assert.equal(restarted.message, original.message);
    assert.notEqual(restarted.pid, original.pid);
    assert.equal((await runtime.services.retire({ serviceId: 'findings', requestId: 'retire' })).state, 'retired');
  } finally {
    close = await runtime.close({ timeoutMs: 10000 });
    console.log(JSON.stringify({ runtimeId: runtime.id, original, restarted, close, reportPath: close.reportPath }));
  }
  assert.equal(close.cleanup, 'complete');
  await assert.rejects(readProcess(processUrl));
  const afterClose = await readProcess(attachedUrl);
  assert.equal(afterClose.pid, attached.pid);
  assert.equal(JSON.parse(await readFile(resolve(directory, 'finding.json'), 'utf8')).message, 'A committed process finding');
  console.log(JSON.stringify({ verified: true, managedStopped: true, storageRetained: true, attachedStillRunning: true, attachedPid: attached.pid }));
} finally {
  if (attached.exitCode === null && attached.signalCode === null) {
    const exited = once(attached, 'exit');
    attached.kill('SIGTERM');
    await exited;
  }
}
