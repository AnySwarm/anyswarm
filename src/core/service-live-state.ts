import type { ServiceLiveState, ServiceStatePresentation, ServiceStateRead } from './service-observation-types.js';
import type { JsonValue, ServiceAdapter } from './service-types.js';

const timeoutMs = 1_000;
const maxBytes = 64 * 1024;
const maxConcurrentReads = 8;

type Source = { instanceId: string; readState?: ServiceAdapter['readState']; ready(): boolean };
type PendingRead = { result: Promise<ServiceStateRead>; cancel(): void };

/** Detach from provider objects and bound the work before redaction or serialization. */
function copyJson(value: unknown): JsonValue {
  let allowance = maxBytes;
  function spend(bytes: number) {
    allowance -= bytes;
    if (allowance < 0) throw new Error('Service state exceeds its size limit');
  }
  function visit(value: unknown, depth: number): JsonValue {
    spend(1);
    if (depth > 32) throw new Error('Service state exceeds its depth limit');
    if (typeof value === 'string') {
      spend(value.length);
      return value;
    }
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
    if (!value || typeof value !== 'object') throw new Error('Service state is not JSON');
    if (Array.isArray(value)) {
      if (value.length > allowance) throw new Error('Service state exceeds its size limit');
      return Array.from({ length: value.length }, (_, index) => visit(data(value, String(index)), depth + 1));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Service state is not a plain JSON object');
    const entries: [string, JsonValue][] = [];
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      spend(key.length + 1);
      entries.push([key, visit(data(value, key), depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  return visit(value, 0);
}

function data(value: object, key: string): unknown {
  const entry = Object.getOwnPropertyDescriptor(value, key);
  if (!entry || !Object.hasOwn(entry, 'value')) throw new Error('Service state requires own data properties');
  return entry.value;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pointer(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && /^(?:\/(?:[^~/]|~[01])*)*$/.test(value);
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function fields(value: unknown): value is ServiceStatePresentation['summary'] {
  return Array.isArray(value) && value.length <= 16 && value.every(field =>
    record(field) && Object.keys(field).every(key => key === 'label' || key === 'path') && label(field.label) && pointer(field.path));
}

function presentationIsValid(value: unknown): value is ServiceStatePresentation {
  return record(value) && Object.keys(value).every(key => key === 'summary' || key === 'tables') &&
    (value.summary === undefined || fields(value.summary)) &&
    (value.tables === undefined || (Array.isArray(value.tables) && value.tables.length <= 4 && value.tables.every(table =>
      record(table) && Object.keys(table).every(key => ['title', 'path', 'columns'].includes(key)) &&
      label(table.title) && pointer(table.path) && fields(table.columns))));
}

function capture(sample: ServiceLiveState, redact: (value: unknown) => unknown): ServiceLiveState {
  if (!record(sample)) throw new Error('Service state must provide a capture record');
  const capturedAt = data(sample, 'capturedAt');
  const revision = Object.hasOwn(sample, 'revision') ? data(sample, 'revision') : undefined;
  const presentation = Object.hasOwn(sample, 'presentation') ? data(sample, 'presentation') : undefined;
  const plain = copyJson({ state: data(sample, 'state'), capturedAt,
    ...(revision === undefined ? {} : { revision }),
    ...(presentation === undefined ? {} : { presentation }) });
  if (!record(plain) || !Object.hasOwn(plain, 'state') || typeof plain.capturedAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(plain.capturedAt) ||
      !Number.isFinite(Date.parse(plain.capturedAt)) ||
      (plain.revision !== undefined && !label(plain.revision)) ||
      (plain.presentation !== undefined && !presentationIsValid(plain.presentation))) {
    throw new Error('Service state has invalid data or presentation');
  }
  const safe = redact({
    state: plain.state,
    ...(plain.revision === undefined ? {} : { revision: plain.revision }),
    ...(plain.presentation === undefined ? {} : { presentation: plain.presentation }),
  }) as Omit<ServiceLiveState, 'capturedAt'>;
  const result = { ...safe, capturedAt: new Date(plain.capturedAt).toISOString() };
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) throw new Error('Service state exceeds its size limit');
  return result;
}

/** One bounded read per Service, with a separate capacity budget from business work. */
export function createServiceStateReader(redact: (value: unknown) => unknown) {
  const pending = new Map<string, PendingRead>();
  const timestamps = new Map<string, string>();
  function failed(source: Source | undefined, status: Exclude<ServiceStateRead['status'], 'available'>, reason: string): ServiceStateRead {
    const capturedAt = source && timestamps.get(source.instanceId);
    return { status, reason, ...(capturedAt ? { capturedAt } : {}) };
  }
  return {
    cancel(instanceId?: string) {
      if (instanceId !== undefined) pending.get(instanceId)?.cancel();
      else for (const read of pending.values()) read.cancel();
    },
    reset(instanceId: string) {
      pending.get(instanceId)?.cancel();
      timestamps.delete(instanceId);
    },
    async read(source: Source | undefined): Promise<ServiceStateRead> {
      if (!source?.ready()) return failed(source, 'unavailable', 'Service is not ready');
      const { instanceId, readState } = source;
      if (!readState) return failed(source, 'unsupported', 'Service does not provide live state');
      const prior = pending.get(instanceId);
      if (prior) return structuredClone(await prior.result);
      if (pending.size >= maxConcurrentReads) return failed(source, 'unavailable', 'Service state reader is busy');
      const controller = new AbortController();
      const reply = Promise.withResolvers<ServiceStateRead>();
      let timer: NodeJS.Timeout;
      function abort(status: 'timeout' | 'unavailable', reason: string) {
        clearTimeout(timer);
        controller.abort();
        reply.resolve(failed(source, status, reason));
      }
      timer = setTimeout(() => abort('timeout', 'Service state read timed out'), timeoutMs);
      pending.set(instanceId, { result: reply.promise, cancel: () => abort('unavailable', 'Service is not ready') });
      async function perform() {
        let result: ServiceStateRead;
        try {
          const raw = await readState!({ signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!source!.ready()) return abort('unavailable', 'Service is not ready');
          const sample = capture(raw, redact);
          timestamps.set(instanceId, sample.capturedAt);
          result = { ...sample, status: 'available' };
        } catch {
          if (controller.signal.aborted) return;
          result = failed(source, 'error', 'Service state read failed');
        } finally {
          clearTimeout(timer);
          pending.delete(instanceId);
        }
        reply.resolve(result);
      }
      void perform();
      return structuredClone(await reply.promise);
    },
  };
}
