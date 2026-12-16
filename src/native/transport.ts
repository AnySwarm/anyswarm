import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { SessionOptions } from './contracts.js';

const maxFrameChars = 16 * 1024 * 1024;

interface Pending {
  resolve(reply: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

// One process group per member. Replies settle a command only; notifications
// determine when the actual model turn ends. Never propagate raw stderr.
export function openTransport(command: string, args: string[], options: SessionOptions,
  observe: (record: any) => void) {
  const group = process.platform !== 'win32';
  // Git environment from a launcher or hook must not redirect an isolated peer.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const child = spawn(command, args, {
    cwd: options.cwd, stdio: ['pipe', 'pipe', 'ignore'], detached: group,
    env: { ...env, ANYSWARM_MEMBER: options.member },
  });
  const pending = new Map<string, Pending>();
  const closed = Promise.withResolvers<void>();
  void closed.promise.catch(() => {}); // A failed group cleanup remains observable to stop.
  let stopping: Promise<void> | undefined;
  let shuttingDown = false;
  let exited = false;
  let failure: string | undefined;

  function signal(name: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, name);
      else child.kill(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw new Error(command + ' cleanup failed');
    }
  }

  function stop(): Promise<void> {
    if (stopping) return stopping;
    shuttingDown = true;
    stopping = (async () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(failure ?? command + ' session closed before acknowledgement'));
      }
      pending.clear();
      child.stdin.destroy();
      if (exited) return closed.promise;
      const attempt = Promise.withResolvers<never>();
      const kill = setTimeout(() => {
        try { signal('SIGKILL'); } catch (error) { attempt.reject(error); }
      }, 1_000);
      const limit = setTimeout(() => attempt.reject(new Error(command + ' shutdown unconfirmed')), 3_000);
      try {
        signal('SIGTERM');
        await Promise.race([closed.promise, attempt.promise]);
      } finally {
        clearTimeout(kill);
        clearTimeout(limit);
      }
    })().catch(error => {
      stopping = undefined;
      throw error;
    });
    return stopping;
  }

  function fail(reason: string) {
    if (shuttingDown) return;
    failure = reason;
    void stop().catch(() => {}); // A later explicit stop still observes cleanup failure.
    options.event({ type: 'failed', error: reason });
  }

  child.once('error', () => fail('Could not launch ' + command + '. Check installation and PATH.'));
  child.stdin.on('error', () => fail(command + ' input closed'));
  child.once('close', () => {
    exited = true;
    // Signal remaining tools at group closure, never by a stale PID on retry.
    try {
      if (group) signal('SIGKILL');
      closed.resolve();
    } catch (error) {
      closed.reject(error);
    }
    fail(command + ' exited unexpectedly');
  });

  // Split only on LF. A bare CR or a Unicode line separator is not a frame
  // boundary. setEncoding preserves multi-byte characters across reads.
  child.stdout.setEncoding('utf8');
  let partial = '';
  child.stdout.on('data', (chunk: string) => {
    if (shuttingDown) return;
    const lines = (partial + chunk).split('\n');
    partial = lines.pop()!;
    if (partial.length > maxFrameChars) return fail(command + ' response too large');
    for (const line of lines) {
      if (shuttingDown) return;
      if (line.length > maxFrameChars) return fail(command + ' response too large');
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); }
      catch { return fail(command + ' returned malformed JSON'); }
      if (!record || typeof record !== 'object' || Array.isArray(record)) return fail(command + ' returned an invalid message');
      const entry = !record.method && pending.get(record.id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(record.id);
        entry.resolve(record);
      } else observe(record);
    }
  });
  child.stdout.on('error', () => fail(command + ' output failed'));
  child.stdout.once('end', () => fail(command + ' output closed'));

  function write(message: Record<string, unknown>) {
    if (shuttingDown) throw new Error(command + ' session closed');
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  function request(message: Record<string, unknown>, timeoutMs = 30_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      write({ ...message, id });
      const timer = setTimeout(() => {
        pending.delete(id);
        const reason = command + ' acknowledgement timed out';
        reject(new Error(reason));
        fail(reason);
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
    });
  }
  options.retainCleanup?.(stop);
  return { request, write, fail, stop };
}
