import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ServiceRegistration } from './services.js';
import { isJson } from './services.js';

/** Private full Service trace, independent of the bounded public evidence index. */
export function createServiceTrace(outputDir: string, redact: (value: unknown) => unknown, controllerEpoch?: number) {
  const path = join(outputDir, controllerEpoch === undefined ? 'service-calls.jsonl' : `service-calls-recovery-${controllerEpoch}.jsonl`);
  let sequence = 0;
  let writer = Promise.resolve();
  let failure: unknown;
  return {
    initialize() { return writeFile(path, '', { flag: 'wx', mode: 0o600 }); },
    record(entry: Record<string, unknown>) {
      let line;
      try { line = JSON.stringify(redact({ ...entry, seq: ++sequence })) + '\n'; }
      catch (error) { failure ??= error; return; }
      writer = writer.then(() => appendFile(path, line, { mode: 0o600 })).catch(error => { failure ??= error; });
    },
    async flush() {
      await writer;
      if (failure) throw failure;
    },
  };
}

/** Optional host-owned snapshots. Export failure remains observable and bounded. */
export async function exportServiceStates(registrations: ReadonlyMap<string, ServiceRegistration>, outputDir: string, redact: (value: unknown) => unknown, timeoutMs = 30_000) {
  const results: { serviceId: string; status: string; exportStartedAt: string; exportEndedAt: string; path?: string; error?: unknown }[] = [];
  for (const [serviceId, registration] of registrations) {
    const { adapter } = registration;
    const exportStartedAt = new Date().toISOString();
    const identity = { serviceId, ...('instanceId' in registration ? { instanceId: registration.instanceId } : {}) };
    const exportState = adapter.exportState?.bind(adapter);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: (typeof results)[number] | undefined;
    try {
      if (typeof exportState !== 'function') {
        result = { ...identity, status: 'not-provided', exportStartedAt, exportEndedAt: new Date().toISOString() };
        continue;
      }
      const state = await Promise.race([
        Promise.resolve().then(() => exportState({ signal: controller.signal })),
        new Promise((_, reject) => { timer = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error('Service state export timed out'), { code: 'SERVICE_TIMEOUT' }));
        }, timeoutMs); }),
      ]);
      if (!isJson(state)) throw Object.assign(new Error('Service state export must return JSON'), { code: 'SERVICE_OUTPUT_INVALID' });
      const metadata = adapter.exportStateMetadata?.(state);
      if (metadata && !isJson(metadata)) throw Object.assign(new Error('Service state metadata must be JSON'), { code: 'SERVICE_OUTPUT_INVALID' });
      const exportEndedAt = new Date().toISOString();
      const serialized = JSON.stringify(redact({ ...identity, exportStartedAt, exportEndedAt, state, ...(metadata ? { metadata } : {}) })) + '\n';
      const filename = `service-state.${serviceId}.${randomUUID()}.json`;
      const path = join(outputDir, filename);
      const truncated = Buffer.byteLength(serialized) > 1024 * 1024;
      const text = truncated ? JSON.stringify(redact({ ...identity, exportStartedAt, exportEndedAt, truncated: true,
        originalBytes: Buffer.byteLength(serialized) })) + '\n' : serialized;
      await writeFile(path, text, { mode: 0o600, flag: 'wx' });
      result = { ...identity, status: truncated ? 'truncated' : 'exported', exportStartedAt, exportEndedAt, path };
    } catch (caught) {
      const error = caught as Error & { code?: string };
      result = { ...identity, status: 'failed', exportStartedAt, exportEndedAt: new Date().toISOString(),
        error: redact({ code: error.code ?? 'SERVICE_UNAVAILABLE', message: error.message }) };
    } finally {
      clearTimeout(timer);
      if (result) {
        try {
          await appendFile(join(outputDir, 'service-states.jsonl'), JSON.stringify({ ...result,
            ...(result.path ? { path: result.path.slice(outputDir.length + 1) } : {}) }) + '\n', { mode: 0o600 });
        } catch {
          result = { ...result, status: 'failed', error: { code: 'SERVICE_STATE_INDEX_WRITE_FAILED', message: 'Service state observation index could not be saved' } };
        }
        results.push(result);
      }
    }
  }
  return results;
}
