import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRuntime, recoverRuntime } from '@anyswarm/anyswarm';
import { hostOptions } from './host.js';

const [mode, directory, runDirectory] = process.argv.slice(2);
try {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const processUrl = `http://127.0.0.1:${process.env.DEMO_PROCESS_PORT ?? 8897}`;
  const options = hostOptions(directory, processUrl);
  const runtime = mode === 'hold' ? await createRuntime(options)
    : await recoverRuntime({ ...options, runDirectory, cleanupOnly: mode === 'cleanup' });
  const snapshot = { runtimeId: runtime.id, runDirectory: resolve(directory, runtime.id),
    mcp: runtime.services.get('findings'), process: runtime.services.get('process') };
  if (mode === 'hold') {
    process.send?.(snapshot);
  } else {
    const close = await runtime.close({ timeoutMs: 10000 });
    process.send?.({ ...snapshot, close });
    process.disconnect?.();
  }
} catch (error) {
  const failure = error as Error & { code?: string };
  process.send?.({ error: { code: failure.code, message: failure.message } });
  process.exitCode = 1;
  process.disconnect?.();
}
