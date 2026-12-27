import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, chown, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { directoryProvider, processExecutor } from '../process/index.js';
import type { Lease } from '../contracts/ports.js';
import type { Activation, Agent, AgentPort, Json } from '../contracts/sdk.js';
import type { ExecutionEnvironment, SessionCommand, SessionIO } from '../contracts/session.js';
import { boundedFile, requireValue, validateCommand } from './common.js';

const exec = promisify(execFile);
const translator = fileURLToPath(new URL('./command-worker.js', import.meta.url));
const key = (lease: Lease) => JSON.stringify(lease);
type Entry = { agent: Agent; project: string; home: string; prepared: Promise<void>; preparing: boolean; active?: { cancel: AbortController; finished: Promise<void> }; retired: boolean };

export interface LocalWorktreeOptions {
  /** Private lease registry. Existing directories must be owned by this user and mode 0700. */
  root: string;
  /** Optional source repository. Each member gets an independent detached worktree. */
  repository?: string;
  revision?: string;
  /** Optional dedicated project parent, used by a container relay with a root-private registry. */
  projectsRoot?: string;
  /** Run only native commands as this OS identity. The trusted supervisor keeps its own identity. */
  user?: { uid: number; gid: number };
  maxBytes?: number;
  stopMs?: number;
}

/** A trusted Linux worktree. This adapter does not provide filesystem or network isolation. */
export function localWorktree(options: LocalWorktreeOptions): ExecutionEnvironment {
  requireValue(options && isAbsolute(options.root));
  requireValue(!options.repository || isAbsolute(options.repository));
  requireValue(!options.projectsRoot || isAbsolute(options.projectsRoot));
  requireValue(options.maxBytes === undefined || Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 && options.maxBytes <= 16 * 1024 * 1024);
  requireValue(options.stopMs === undefined || Number.isSafeInteger(options.stopMs) && options.stopMs > 0 && options.stopMs <= 60000);
  requireValue(!options.revision || typeof options.revision === 'string' && !options.revision.startsWith('-') && !options.revision.includes('\0'));
  requireValue(!options.user || [options.user.uid, options.user.gid].every(n => Number.isSafeInteger(n) && n > 0));
  const base = directoryProvider({ root: options.root });
  const entries = new Map<string, Entry>();
  const stopping = new Map<string, Promise<'stopped' | 'unknown'>>();
  const register = (lease: Lease, agent: Agent) => {
    const parent = options.projectsRoot ? join(options.projectsRoot, lease.resourceKey) : base.workspace(lease);
    const entry: Entry = { agent: structuredClone(agent), project: join(parent, 'project'), home: join(parent, 'home'), retired: false, preparing: false, prepared: Promise.resolve() };
    entries.set(key(lease), entry);
    return entry;
  };
  const checked = (lease: Lease) => { base.workspace(lease); const value = entries.get(key(lease)); requireValue(value, 'CONFLICT'); return value; };
  async function supervised(lease: Lease, entry: Entry, command: SessionCommand, io: SessionIO,
    project: string, user?: LocalWorktreeOptions['user']): ReturnType<ExecutionEnvironment['execute']> {
    // Synchronous deployment checks can fail before a session is opened.
    // Do not publish a running writer until that setup has succeeded.
    let executor: ReturnType<typeof processExecutor>;
    try {
      executor = processExecutor({
        root: options.root, command: process.execPath, args: [translator],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
        maxBytes: options.maxBytes ?? 16 * 1024 * 1024, maxCalls: 1024, stopMs: options.stopMs ?? 2500,
      });
    } catch { return 'failed'; }
    const cancel = new AbortController();
    const abort = () => cancel.abort();
    io.signal.addEventListener('abort', abort, { once: true });
    if (io.signal.aborted) cancel.abort();
    const complete = Promise.withResolvers<void>();
    entry.active = { cancel, finished: complete.promise };
    const activation: Activation = { kind: 'activation', run: entry.agent.run, id: randomUUID(), generation: 1 };
    const value = { command, input: io.input, home: entry.home, project, ...(user && { user }) } as unknown as Json;
    const cause = { kind: 'input' as const, value };
    const port = {
      self: entry.agent, activation, cause,
      async bindings() { return []; },
      async invoke(_m: unknown, op: string, input: { line: string }) {
        requireValue(op === 'line' && typeof input?.line === 'string');
        const reply = await io.onLine(input.line);
        requireValue(reply === undefined || (typeof reply === 'string' && !reply.includes('\n')));
        return { value: reply ?? null, operationId: randomUUID(), effect: 'none' };
      },
    } as unknown as AgentPort;
    try {
      await executor.open(entry.agent, lease);
      const settled = Promise.withResolvers<'settled' | 'failed'>();
      const admitted = await executor.dispatch(activation, entry.agent, cause, port, cancel.signal, result => settled.resolve(result));
      if (admitted !== 'accepted') {
        const stopped = await executor.stop(entry.agent, { requestId: randomUUID() });
        return admitted === 'unknown' || stopped !== 'stopped' ? 'unknown' : 'failed';
      }
      // A cancelled process may retain a writer. Its observed status is authoritative.
      const cancelled = new Promise<'cancelled'>(resolve => {
        if (cancel.signal.aborted) resolve('cancelled');
        else cancel.signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
      });
      let state = await Promise.race([settled.promise, cancelled]);
      if (state === 'cancelled') {
        await executor.interrupt(activation, { requestId: randomUUID() });
        const current = await executor.status(activation);
        state = current === 'settled' || current === 'failed' ? current : 'cancelled';
      }
      const stopped = await executor.stop(entry.agent, { requestId: randomUUID() });
      return stopped === 'stopped' ? state === 'settled' && !cancel.signal.aborted ? 'settled' : 'failed' : 'unknown';
    } catch {
      const result = await executor.stop(entry.agent, { requestId: randomUUID() }).catch(() => 'unknown');
      return result === 'stopped' ? 'failed' : 'unknown';
    } finally {
      io.signal.removeEventListener('abort', abort);
      entry.active = undefined;
      complete.resolve();
    }
  }

  async function prepare(lease: Lease, entry: Entry, signal: AbortSignal) {
    await mkdir(dirname(entry.project), { recursive: true, mode: options.user ? 0o755 : 0o700 });
    await mkdir(entry.home, { recursive: false, mode: 0o700 });
    if (options.repository) {
      const { stdout } = await exec('git', ['-C', options.repository, 'rev-parse', '--verify', (options.revision ?? 'HEAD') + '^{commit}']);
      const revision = stdout.trim();
      requireValue(/^[a-f0-9]{40,64}$/.test(revision));
      // Checkout hooks can leave detached writers behind. Account for the
      // entire process tree under the lease before making the project usable.
      const checkout = { command: 'git', args: ['-C', options.repository, 'worktree', 'add', '--detach', entry.project, revision] };
      const state = await supervised(lease, entry, checkout, { signal, input: '', async onLine() {} }, dirname(entry.project));
      signal.throwIfAborted();
      requireValue(state === 'settled', 'UNAVAILABLE');
    } else await mkdir(entry.project, { recursive: false, mode: 0o700 });
    if (options.user) {
      await chown(entry.project, options.user.uid, options.user.gid);
      await chown(entry.home, options.user.uid, options.user.gid);
      await chmod(dirname(entry.project), 0o711);
    }
  }
  async function performStop(lease: Lease): Promise<'stopped' | 'unknown'> {
    try {
      const entry = checked(lease);
      // Preparation also writes outside the supervised checkout. Wait for
      // all filesystem work to settle before confirming a stop.
      if (entry.preparing) return 'unknown';
      if (entry.active) {
        entry.active.cancel.abort();
        let timer: NodeJS.Timeout | undefined;
        try {
          const done = await Promise.race([entry.active.finished.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), options.stopMs ?? 2500); })]);
          if (!done) return 'unknown';
        } finally { clearTimeout(timer); }
      }
      return await base.stopWriters(entry.agent, lease);
    } catch { return 'unknown'; }
  }
  async function stop(lease: Lease): Promise<'stopped' | 'unknown'> {
    const id = key(lease);
    let result = stopping.get(id);
    if (!result) { result = performStop(lease).finally(() => stopping.delete(id)); stopping.set(id, result); }
    return await result;
  }
  return {
    provider: {
      ...base,
      async allocate(agent, request, signal) {
        signal.throwIfAborted();
        const lease = await base.allocate(agent, request, signal);
        let entry = entries.get(key(lease));
        if (!entry) {
          const created = register(lease, agent);
          created.preparing = true;
          created.prepared = prepare(lease, created, signal).finally(() => { created.preparing = false; });
          entry = created;
        }
        await entry.prepared;
        signal.throwIfAborted();
        requireValue(!entry.retired, 'CONFLICT');
        return lease;
      },
      async find(agent, request) {
        const found = await base.find(agent, request);
        if (found !== 'unknown') for (const lease of found) if (!entries.has(key(lease))) register(lease, agent);
        return found;
      },
      async release(lease, request) {
        const entry = entries.get(key(lease));
        if (!entry) return await base.release(lease, request);
        entry.retired = true;
        if (await stop(lease) !== 'stopped') return 'unknown';
        try {
          if (options.repository) {
            const listed = await exec('git', ['-C', options.repository, 'worktree', 'list', '--porcelain', '-z']);
            if (listed.stdout.split('\0').includes('worktree ' + entry.project)) await exec('git', ['-C', options.repository, 'worktree', 'remove', '--force', entry.project]);
          }
          if (options.projectsRoot) {
            const { rm } = await import('node:fs/promises');
            await rm(dirname(entry.project), { recursive: true, force: true });
          }
          const result = await base.release(lease, request);
          if (result === 'released') entries.delete(key(lease));
          return result;
        } catch { return 'unknown'; }
      },
      async stopWriters(agent, lease) {
        let entry = entries.get(key(lease));
        if (!entry) {
          if (await base.stopWriters(agent, lease) !== 'stopped') return 'unknown';
          entry = register(lease, agent);
        }
        if (entry.agent.kind !== agent.kind || entry.agent.id !== agent.id || entry.agent.run !== agent.run || entry.agent.generation !== agent.generation) return 'unknown';
        return await stop(lease);
      },
    },
    async execute(lease: Lease, command: SessionCommand, io: SessionIO) {
      validateCommand(command);
      requireValue(typeof io.input === 'string' && !io.input.includes('\n'));
      const entry = checked(lease);
      await entry.prepared;
      requireValue(!entry.active && !entry.retired && !stopping.has(key(lease)), 'CONFLICT');
      return await supervised(lease, entry, command, io, entry.project, options.user);
    },
    stop,
    async readFile(lease, path, maxBytes) {
      const entry = checked(lease);
      requireValue(!entry.preparing && !entry.active && await base.stopWriters(entry.agent, lease) === 'stopped', 'CONFLICT');
      return await boundedFile(entry.project, path, maxBytes);
    },
  };
}
