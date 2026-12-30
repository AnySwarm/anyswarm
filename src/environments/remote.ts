import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Workspace } from './workspace.js';
import type { Agent, Request } from '../contracts/sdk.js';
import type { Lease } from '../contracts/ports.js';
import type { ExecutionEnvironment } from '../contracts/session.js';
import { relayVersion, requireValue, safePath, validateCommand } from './common.js';

export interface RemoteResource {
  id: string;
  url: string;
}
export type ProjectMount = {
  id: string; directory: string; identity: string; mode: 'rw'; protocol: 'workspace-v1';
};
export interface EnvironmentDriver {
  mount?(project: Workspace): Promise<ProjectMount>;
  kind: string;
  configuration: string;
  /** Drivers with an explicit issue boundary can prove a failed preparation never sent create. */
  readonly tracksCreate?: true;
  create(identity: string, token: string, signal: AbortSignal, project?: ProjectMount, issue?: () => void): Promise<RemoteResource>;
  find(identity: string, project?: ProjectMount): Promise<RemoteResource[]>;
  verify(resource: RemoteResource, identity: string, project?: ProjectMount): Promise<'live' | 'owned' | 'exited' | 'missing' | 'unknown'>;
  remove(resource: RemoteResource, identity: string, project?: ProjectMount, requireExit?: boolean): Promise<'released' | 'unknown'>;
  headers?(resource: RemoteResource): Promise<Readonly<Record<string, string>>>;
}
export type EnvironmentEvent = { kind: 'allocated' | 'released' | 'stopped'; provider: string; resourceId: string; identity: string };
export interface RemoteEnvironmentOptions {
  root: string; startupMs?: number; stopMs?: number;
  /** Observation only. Events contain resource identities, never endpoint credentials. */
  observe?(event: EnvironmentEvent): void;
}
type Row = { exited?: boolean; issued?: boolean; project?: ProjectMount; agent: Agent; allocation: string; identity: string; token: string; state: 'creating' | 'active' | 'deleting' | 'released'; resource?: RemoteResource; order?: number };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** @internal Shared authenticated control transport for Docker and OpenSandbox. */
export function remoteEnvironment(options: RemoteEnvironmentOptions, driver: EnvironmentDriver): ExecutionEnvironment {
  requireValue(isAbsolute(options.root));
  mkdirSync(options.root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(options.root);
  requireValue(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077) && realpathSync(options.root) === options.root, 'DENIED');
  const store = join(options.root, 'environment.json');
  const snapshot = () => existsSync(store) ? readFileSync(store, 'utf8') : undefined;
  let original = snapshot();
  const saved = original !== undefined ? JSON.parse(original) as { deployment: string; kind: string; configuration: string; rows: Row[] } : { deployment: randomUUID(), kind: driver.kind, configuration: driver.configuration, rows: [] };
  requireValue(saved.kind === driver.kind && saved.configuration === driver.configuration && typeof saved.deployment === 'string' && Array.isArray(saved.rows), 'CONFLICT');
  for (const row of saved.rows) {
    if (row.resource) row.resource = { id: row.resource.id, url: row.resource.url };
  }
  const observed = (kind: EnvironmentEvent['kind'], row: Row) => {
    if (row.resource) { try { options.observe?.({ kind, provider: driver.kind, resourceId: row.resource.id, identity: row.identity }); } catch { /* Observers do not own a resource. */ } }
  };
  const running = new Map<string, Promise<Lease>>();
  const active = new Map<string, Promise<void>>();
  const stopping = new Map<string, Promise<'stopped' | 'unknown'>>();
  // One owner per private root. Serialize compare-and-replace across processes,
  // without holding a lock over provider I/O or leaving a stale PID lock on crash.
  const current = () => requireValue(snapshot() === original, 'CONFLICT');
  const write = () => {
    const lock = new DatabaseSync(join(options.root, 'registry-lock.sqlite'));
    try {
      lock.exec('PRAGMA busy_timeout = 1000; BEGIN IMMEDIATE');
      current();
      const temporary = store + '.' + randomUUID();
      const bytes = JSON.stringify(saved);
      writeFileSync(temporary, bytes, { mode: 0o600 });
      renameSync(temporary, store);
      original = bytes;
    } finally { lock.close(); }
  };
  write();
  function nextOrder(row: Row) {
    // Persist admission order before sending. A delayed execute cannot start
    // after the relay confirms a later stop, even across separate connections.
    requireValue(row.order !== undefined && Number.isSafeInteger(row.order) && row.order < Number.MAX_SAFE_INTEGER, 'CONFLICT');
    row.order++;
    write();
    return row.order;
  }
  const owner = (a: Agent) => digest([a.kind, a.run, a.id, a.generation]);
  const leaseFor = (row: Row): Lease => ({ provider: driver.kind, deployment: saved.deployment, resourceKey: row.identity, generation: row.agent.generation });
  const rowFor = (lease: Lease) => {
    current();
    requireValue(lease.provider === driver.kind && lease.deployment === saved.deployment, 'CONFLICT');
    const row = saved.rows.find(row => row.identity === lease.resourceKey);
    requireValue(row && row.agent.generation === lease.generation, 'CONFLICT');
    return row;
  };
  async function control(row: Row, path: string, body?: unknown, signal = AbortSignal.timeout(options.stopMs ?? 5000)) {
    requireValue(row.resource, 'CONFLICT');
    const response = await fetch(row.resource.url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...await driver.headers?.(row.resource), 'x-anyswarm-environment-token': row.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal,
    });
    requireValue(response.ok, 'UNAVAILABLE');
    return response;
  }
  async function ready(row: Row, signal: AbortSignal) {
    const deadline = Date.now() + (options.startupMs ?? 30000);
    let health: { version?: number; project?: ProjectMount };
    for (;;) {
      signal.throwIfAborted();
      try {
        const response = await control(row, '/health', undefined, AbortSignal.any([signal, AbortSignal.timeout(1000)]));
        health = await response.json() as typeof health;
        break;
      }
      catch { requireValue(Date.now() < deadline, 'UNAVAILABLE'); await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    requireValue(health.version === relayVersion, 'CONFLICT');
    const expected = row.project;
    if (expected) {
      const actual = health.project;
      requireValue(actual?.protocol === expected.protocol && actual.id === expected.id &&
        actual.directory === '/project' && actual.identity === expected.identity && actual.mode === 'rw', 'CONFLICT');
    } else requireValue(!health.project, 'CONFLICT');
    await control(row, '/init', { agent: row.agent, requestId: row.allocation, project: expected?.id }, signal);
    signal.throwIfAborted();
    row.order ??= 0;
  }
  async function performStop(lease: Lease): Promise<'stopped' | 'unknown'> {
    const signal = AbortSignal.timeout(options.stopMs ?? 5000);
    let abort: (() => void) | undefined;
    try {
      const timedOut = new Promise<'unknown'>(resolve => {
        abort = () => resolve('unknown');
        signal.addEventListener('abort', abort, { once: true });
      });
      const operation = (async (): Promise<'stopped' | 'unknown'> => {
        const row = rowFor(lease);
        if (row.state === 'released') return 'stopped';
        requireValue(row.resource, 'CONFLICT');
        const state = await driver.verify(row.resource, row.identity, row.project);
        // An expired verification must never send a delayed stop to a later turn.
        signal.throwIfAborted();
        if (state === 'missing') return 'stopped';
        if (state === 'exited') {
          current();
          row.exited = true;
          write();
          observed('stopped', row);
          return 'stopped';
        }
        if (state !== 'live') return 'unknown';
        const order = nextOrder(row);
        const response = await control(row, '/stop', { order }, signal);
        const reply = await response.json() as { status?: unknown; order?: number };
        const stopped = reply.order === order && reply.status === 'stopped';
        if (stopped) observed('stopped', row);
        return stopped ? 'stopped' : 'unknown';
      })();
      return await Promise.race([operation, timedOut]);
    } catch { return 'unknown'; }
    finally { if (abort) signal.removeEventListener('abort', abort); }
  }
  async function stop(lease: Lease): Promise<'stopped' | 'unknown'> {
    try {
      const row = rowFor(lease);
      let result = stopping.get(row.identity);
      if (!result) {
        result = performStop(lease).finally(() => stopping.delete(row.identity));
        stopping.set(row.identity, result);
      }
      return await result;
    } catch { return 'unknown'; }
  }

  async function allocate(agent: Agent, request: Request, signal: AbortSignal, project?: ProjectMount) {
    current();
    requireValue(agent.kind === 'agent' && !!agent.run && !!agent.id && Number.isSafeInteger(agent.generation) && agent.generation > 0 && !!request.requestId);
    const key = owner(agent);
    const existing = saved.rows.find(row => owner(row.agent) === key);
    if (existing) requireValue(!existing.exited && digest(existing.project ?? null) === digest(project ?? null) && existing.allocation === request.requestId && ['creating', 'active'].includes(existing.state), 'CONFLICT');
    let pending = running.get(key);
    if (!pending) {
      pending = (async () => {
        signal.throwIfAborted();
        let row = saved.rows.find(row => owner(row.agent) === key);
        if (row) requireValue(row.allocation === request.requestId && ['creating', 'active'].includes(row.state), 'CONFLICT');
        else { row = { ...(driver.tracksCreate && {issued:false}), project, agent: structuredClone(agent), allocation: request.requestId, identity: digest([saved.deployment, key, request.requestId]).slice(0, 63), token: randomBytes(32).toString('hex'), state: 'creating' }; saved.rows.push(row); write(); }
        if (!row.resource) {
          const found = await driver.find(row.identity, row.project);
          requireValue(found.length <= 1, 'CONFLICT');
          const creating = row;
          const issue = () => {
            if (creating.issued === false) {
              creating.issued = true;
              write();
            }
          };
          if (found.length) issue();
          else requireValue(!driver.tracksCreate || row.issued === false, 'CONFLICT');
          row.resource = found[0] ?? await driver.create(row.identity, row.token, signal, row.project, issue);
          write();
        }
        requireValue(await driver.verify(row.resource, row.identity, row.project) === 'live', 'CONFLICT');
        await ready(row, signal);
        row.state = 'active'; write(); observed('allocated', row);
        return leaseFor(row);
      })();
      running.set(key, pending);
      void pending.finally(() => running.delete(key)).catch(() => {});
    }
    return await pending;
  }
  return {
    provider: {
      deployment: saved.deployment, capabilities: [],
      allocate: (a, req, signal) => allocate(a, req, signal),
      ...(driver.mount && {
        async allocateInWorkspace(agent: Agent, request: Request, signal: AbortSignal, project: Workspace) {
          signal.throwIfAborted();
          return allocate(agent, request, signal, await driver.mount!(project));
        },
      }),
      async find(agent, request) {
        try {
          current();
          const key = owner(agent);
          if (running.has(key)) return 'unknown';
          const row = saved.rows.find(row => owner(row.agent) === key);
          if (!row || row.state === 'released') return [];
          requireValue(row.allocation === request.requestId, 'CONFLICT');
          if (!row.resource) {
            const found = await driver.find(row.identity, row.project);
            // A retry or another lookup may have started while discovery was in flight.
            current();
            if (running.has(key) || row.resource || row.state !== 'creating') return 'unknown';
            if (!found.length && row.issued === false) {
              // A fresh, empty lookup and a persisted pre-issue state prove absence.
              row.state = 'released';
              row.token = '';
              write();
              return [];
            }
            if (found.length !== 1) return 'unknown';
            row.resource = found[0]; write();
          }
          const state = await driver.verify(row.resource, row.identity, row.project);
          if (running.has(key)) return 'unknown';
          return state === 'live' || state === 'owned' || state === 'exited' ? [leaseFor(row)] : state === 'missing' ? [] : 'unknown';
        } catch { return 'unknown'; }
      },
      async stopWriters(agent, lease) {
        try { requireValue(owner(rowFor(lease).agent) === owner(agent), 'CONFLICT'); return await stop(lease); }
        catch { return 'unknown'; }
      },
      async release(lease) {
        try {
          const row = rowFor(lease);
          if (row.state === 'released') return 'released';
          // An in-flight initializer can still publish an active row. Let it
          // settle before deletion and fence fresh allocation before any I/O.
          if (running.has(owner(row.agent))) return 'unknown';
          row.state = 'deleting'; write();
          if (!row.resource) {
            const found = await driver.find(row.identity, row.project);
            if (found.length > 1) return 'unknown';
            row.resource = found[0]; write();
            if (!row.resource) return 'unknown';
          }
          // Deleting the entire container also stops writers if its relay is unavailable.
          const result = await driver.remove(row.resource, row.identity, row.project, row.exited);
          if (result !== 'released') return 'unknown';
          row.state = 'released'; row.token = ''; write(); observed('released', row);
          return 'released';
        } catch { return 'unknown'; }
      },
    },
    async execute(lease, command, io) {
      validateCommand(command);
      requireValue(typeof io.input === 'string' && !io.input.includes('\n'));
      const row = rowFor(lease);
      requireValue(row.state === 'active' && !row.exited && row.resource && !active.has(row.identity) && !stopping.has(row.identity), 'CONFLICT');
      const finished = Promise.withResolvers<void>(); active.set(row.identity, finished.promise);
      let aborted = false;
      const abort = () => { aborted = true; void stop(lease); };
      io.signal.addEventListener('abort', abort, { once: true });
      if (io.signal.aborted) abort();
      try {
        if (aborted) return await stop(lease) === 'stopped' ? 'failed' : 'unknown';
        // Reserve before verification so a concurrent stop can fence this request.
        const order = nextOrder(row);
        if (row.project) {
          requireValue(await driver.verify(row.resource, row.identity, row.project) === 'live', 'CONFLICT');
          current();
          requireValue(row.order === order && row.state === 'active' && !aborted, 'CONFLICT');
        }
        const execution = randomUUID();
        const response = await control(row, '/execute', { id: execution, order, command, input: io.input, heartbeat:true }, io.signal);
        requireValue(response.body, 'UNAVAILABLE');
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let pending = '', bytes = 0, expected = 0;
        for await (const part of response.body) {
          bytes += part.byteLength; requireValue(bytes <= 16 * 1024 * 1024, 'FULL');
          pending += decoder.decode(part, { stream: true });
          for (let index; (index = pending.indexOf('\n')) >= 0;) {
            const frame = JSON.parse(pending.slice(0, index)) as { type: string; id?: string; line?: string; status?: string };
            pending = pending.slice(index + 1);
            if (frame.type === 'heartbeat') {
              requireValue(frame.id === execution && Object.keys(frame).length === 2, 'CONFLICT');
              continue;
            }
            if (frame.type === 'end') {
              requireValue(['settled', 'failed', 'unknown'].includes(frame.status!));
              return frame.status as 'settled' | 'failed' | 'unknown';
            }
            requireValue(frame.type === 'line' && frame.id === execution + ':' + expected++ && typeof frame.line === 'string');
            let rejectAbort: (() => void) | undefined;
            const cancelled = new Promise<never>((_resolve, reject) => {
              rejectAbort = () => reject(Error('Cancelled'));
              io.signal.addEventListener('abort', rejectAbort, { once: true });
              if (io.signal.aborted) rejectAbort();
            });
            let line: string | undefined;
            try { line = await Promise.race([io.onLine(frame.line), cancelled]); }
            finally { if (rejectAbort) io.signal.removeEventListener('abort', rejectAbort); }
            requireValue(line === undefined || (typeof line === 'string' && !line.includes('\n')));
            await control(row, '/reply', { id: frame.id, ...(line === undefined ? {} : { line }) }, io.signal);
          }
        }
        return 'unknown';
      } catch { return await stop(lease) === 'stopped' ? 'failed' : 'unknown'; }
      finally { io.signal.removeEventListener('abort', abort); active.delete(row.identity); finished.resolve(); }
    },
    stop,
    async readFile(lease, path, maxBytes) {
      safePath(path);
      requireValue(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 16 * 1024 * 1024);
      const row = rowFor(lease);
      requireValue(!row.project, 'DENIED');
      requireValue(!active.has(row.identity) && await stop(lease) === 'stopped', 'CONFLICT');
      const response = await control(row, '/read', { path, maxBytes });
      requireValue(response.body, 'UNAVAILABLE');
      const parts: Uint8Array[] = []; let size = 0;
      for await (const part of response.body) { size += part.byteLength; requireValue(size <= maxBytes, 'FULL'); parts.push(part); }
      const data = new Uint8Array(size); let offset = 0;
      for (const part of parts) { data.set(part, offset); offset += part.byteLength; }
      return data;
    },
  };
}
