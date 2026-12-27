import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Executor, Lease } from '../contracts/ports.js';
import type { Activation, Agent, AgentPort, Cause } from '../contracts/sdk.js';
import { dispatchTool } from '../adapters/index.js';
import { check, same } from '../core/supervisor/commands.js';
import { DirectoryStore, type DirectoryOptions } from './store.js';

export { directoryProvider, type DirectoryOptions, type DirectoryProvider } from './store.js';
export { directoryArtifacts, type DirectoryArtifactOptions } from './artifacts.js';

type Options = DirectoryOptions & {
  /** Time between a graceful stop request and escalation for any remaining children. */
  graceMs?: number;
  /** Upper bound on each stop observation. Lack of proof returns unknown. */
  stopMs?: number;
  /** Per-direction byte limit for stdin, stdout and stderr in one activation. */
  maxBytes?: number;
};

export interface ProcessOptions extends Options {
  command: string;
  args?: readonly string[];
  /** Explicit process environment, in addition to a standard PATH. Never inherited wholesale. */
  env?: Readonly<Record<string, string>>;
  maxCalls?: number;
}

export interface CodexOptions extends Options {
  /** Name of a currently bound Medium. Only append to this topic is possible. */
  medium: string;
  topic: string;
  binary?: string;
}

type State = Awaited<ReturnType<Executor['status']>>;
type Session = { lease: Lease; id: string; closing: boolean; current?: Turn; history: Set<string> };
type Turn = {
  state: State;
  signal: AbortController;
  finished: Promise<void>;
};

const python = '/usr/bin/python3';
const worker = fileURLToPath(new URL('supervisor.py', import.meta.url));
const schema = fileURLToPath(new URL('intent.schema.json', import.meta.url));
const key = (x: Agent | Activation) => JSON.stringify([x.run, x.id, x.generation]);

function limit(n: number, upper: number) {
  check(Number.isSafeInteger(n) && n > 0 && n <= upper, 'INVALID');
  return n;
}

async function stopped(turn: Turn, ms: number): Promise<'stopped' | 'unknown'> {
  turn.signal.abort();
  let timeout: NodeJS.Timeout | undefined;
  const wait = new Promise<void>(resolve => {
    timeout = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([turn.finished, wait]);
    return turn.state === 'settled' || turn.state === 'failed' ? 'stopped' : 'unknown';
  } finally {
    clearTimeout(timeout);
  }
}

function executor(options: ProcessOptions, target?: { medium: string; topic: string }): Executor {
  const store = new DirectoryStore(options);
  const sessions = new Map<string, Session>();
  const turns = new Map<string, Turn>();
  const grace = limit(options.graceMs ?? 150, 30_000);
  const wait = limit(options.stopMs ?? 1_500, 60_000);
  const maxBytes = limit(options.maxBytes ?? 1_048_576, 16_777_216);
  const maxCalls = limit(options.maxCalls ?? 64, 1024);
  const args = [options.command, ...(options.args ?? [])];
  const env = { PATH: '/usr/bin:/bin', ...options.env };
  check(isAbsolute(args[0]) && args.every(arg => typeof arg === 'string' && !arg.includes('\0')), 'INVALID');
  check(Object.entries(env).every(([k, v]) =>
    k.length > 0 && !/[=\0]/.test(k) && typeof v === 'string' && !v.includes('\0')), 'INVALID');
  // Keep deployment-specific command arguments and environment out of the supervisor's argv and loader.
  const launch = JSON.stringify({ args, env }) + '\n';
  check(Buffer.byteLength(launch) <= 65_536, 'FULL');
  accessSync(python, constants.X_OK);
  accessSync(worker, constants.R_OK);
  accessSync(args[0], constants.X_OK);

  async function execute(session: Session, port: AgentPort, cause: Cause, cancel: AbortController): Promise<State> {
    const bindings = await port.bindings();
    const destination = target && bindings.find(b => b.name === target.medium &&
      b.committedWrites.some(g => g.topic === target.topic && g.ops.includes('append')));
    const input = target
      ? cause.kind !== 'change' && typeof cause.value === 'string' && destination ? cause.value : undefined
      : JSON.stringify({ self: port.self, activation: port.activation, cause, bindings }) + '\n';
    if (!input || Buffer.byteLength(input) > maxBytes || cancel.signal.aborted || session.closing) return 'failed';

    const { lease, id } = session;
    const writer = randomUUID();
    const cwd = store.reserve(lease, id, writer);
    let child;
    try {
      child = spawn(python, ['-I', '-B', worker, store.path, lease.resourceKey, id, writer, String(grace)], {
        cwd, env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      });
    } catch {
      store.cancelUnstarted(lease, id, writer);
      return 'failed';
    }

    // The private control pipe never reaches the command. EOF also stops it when the host dies.
    if (child.pid === undefined) {
      child.on('error', () => {}); // Node emits spawn errors on the next tick.
      store.cancelUnstarted(lease, id, writer);
      return 'failed';
    }
    const control = child.stdio[3] as Duplex;
    const closed = new Promise<number | null>(resolve => {
      child.on('error', () => cancel.abort());
      child.once('close', code => resolve(code));
    });
    const abort = () => {
      if (!control.destroyed && !control.writableEnded) control.end('0');
    };
    cancel.signal.addEventListener('abort', abort, { once: true });
    control.on('error', () => cancel.abort());
    child.stdin.on('error', () => { /* a command can exit without consuming its last reply */ });
    let errors = 0;
    child.stderr.on('error', () => cancel.abort());
    child.stderr.on('data', (data: Buffer) => {
      errors += data.length;
      if (errors > maxBytes) cancel.abort();
    });
    let sent = Buffer.byteLength(input);
    let output = '';
    const io = (async () => {
      let calls = 0;
      let received = 0;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      for await (const data of child.stdout) {
        received += data.length;
        check(received <= maxBytes, 'FULL');
        output += decoder.decode(data, { stream: true });
        if (target) continue;
        for (let eol; (eol = output.indexOf('\n')) >= 0;) {
          check(!cancel.signal.aborted && ++calls <= maxCalls, 'FULL');
          const line = output.slice(0, eol);
          output = output.slice(eol + 1);
          const reply = await dispatchTool(port, line);
          if (cancel.signal.aborted) return;
          const encoded = JSON.stringify(reply) + '\n';
          sent += Buffer.byteLength(encoded);
          check(sent <= maxBytes, 'FULL');
          child.stdin.write(encoded);
        }
      }
      output += decoder.decode();
      check(target || !output.length, 'INVALID');
    })().catch(() => cancel.abort());

    control.write(launch);
    if (target) child.stdin.end(input);
    else child.stdin.write(input);
    const code = await closed;
    cancel.signal.removeEventListener('abort', abort);
    if (!store.finished(lease, id)) return 'unknown';
    if (!cancel.signal.aborted) {
      // An attached tool call may still be awaiting a reply after process exit.
      // Abort leaves that effect with Core for reconciliation. It cannot start a second call.
      await Promise.race([io, new Promise<void>(resolve => cancel.signal.addEventListener('abort', () => resolve(), { once: true }))]);
    }
    if (code !== 0 || cancel.signal.aborted) return 'failed';
    if (target && destination) {
      const intent = JSON.parse(output);
      check(intent && Object.keys(intent).length === 1 && typeof intent.value === 'string', 'INVALID');
      const answer = await dispatchTool(port, JSON.stringify({
        method: 'invoke',
        args: [destination.medium, 'append', { topic: target.topic, data: intent.value },
          { requestId: 'result-' + port.activation.id }],
      }));
      const result = answer as { ok?: boolean; value?: { effect?: string } };
      if (!result.ok || result.value?.effect !== 'committed') return 'failed';
    }
    return 'settled';
  }

  return {
    async open(agent, lease) {
      check(!sessions.has(key(agent)), 'CONFLICT');
      const id = store.open(agent, lease);
      sessions.set(key(agent), { lease: { ...lease }, id, closing: false, history: new Set() });
      return { instance: id, capabilities: ['boundedStop'] };
    },
    async dispatch(x, a, cause, port, signal, onSettled) {
      const session = sessions.get(key(a));
      if (!session || session.closing || session.current || turns.has(key(x)) || signal.aborted ||
          !same(a, port.self) || !same(x, port.activation) || x.run !== a.run ||
          !store.finished(session.lease, session.id)) return 'rejected';
      const cancel = new AbortController();
      const abort = () => cancel.abort();
      signal.addEventListener('abort', abort, { once: true });
      const done = Promise.withResolvers<void>();
      const turn: Turn = { state: 'busy', signal: cancel, finished: done.promise };
      session.current = turn;
      session.history.add(key(x));
      turns.set(key(x), turn);
      void execute(session, port, cause, cancel)
        .catch((): State => {
          try { return store.finished(session.lease, session.id) ? 'failed' : 'unknown'; }
          catch { return 'unknown'; }
        })
        .then(status => {
          signal.removeEventListener('abort', abort);
          turn.state = status;
          done.resolve();
          if (status === 'settled' || status === 'failed') {
            session.current = undefined;
            onSettled?.(status);
          }
        });
      return 'accepted';
    },
    async status(x) {
      return turns.get(key(x))?.state ?? 'unknown';
    },
    async interrupt(x) {
      const turn = turns.get(key(x));
      return turn ? stopped(turn, wait) : 'unknown';
    },
    async stop(agent) {
      const name = key(agent);
      const session = sessions.get(name);
      if (!session) return 'unknown';
      session.closing = true;
      const turn = session.current;
      // A transient registry error can leave a finished turn in unknown.
      // Recheck the persisted writer under lock, but never detach a busy turn.
      if (turn && await stopped(turn, wait) !== 'stopped' && turn.state !== 'unknown') return 'unknown';
      try {
        store.stop(agent, session.lease, session.id);
        for (const id of session.history) turns.delete(id);
        sessions.delete(name);
        return 'stopped';
      } catch {
        return 'unknown';
      }
    },
  };
}

/** A trusted absolute command receives one JSON context line and can request one tool per line. */
export function processExecutor(options: ProcessOptions): Executor {
  return executor(options);
}

/** One read-only Codex CLI invocation per explicit string input. The CLI cannot choose the target. */
export function codexExecutor(options: CodexOptions): Executor {
  check(!!options.medium && !!options.topic, 'INVALID');
  const env: Record<string, string> = {};
  for (const name of ['HOME', 'PATH', 'CODEX_HOME']) {
    if (process.env[name]) env[name] = process.env[name]!;
  }
  const binary = options.binary ?? (env.PATH ?? '').split(delimiter)
    .filter(path => isAbsolute(path)).map(path => join(path, 'codex')).find(path => {
      try { accessSync(path, constants.X_OK); return true; } catch { return false; }
    });
  check(binary, 'UNAVAILABLE');
  const adapter = executor({
    root: options.root,
    graceMs: options.graceMs,
    stopMs: options.stopMs,
    maxBytes: options.maxBytes,
    command: binary,
    args: ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never', '--output-schema', schema, '-'],
    env,
  }, { medium: options.medium, topic: options.topic });
  // Stopping the CLI cannot establish whether the model service has billed this request.
  return { ...adapter, nonRecoverable: true };
}
