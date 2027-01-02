import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import type { Json } from '../contracts/sdk.js';
import type { NativeInput, NativeOutput, NativeReply } from '../contracts/session.js';

export type ObjectValue = Record<string, unknown>;
export type Emit = (frame: NativeOutput) => void;
export type Invoke = (id: string, name: string, args: Json) => Promise<NativeReply>;
export type NativeState = {
  owner: string;
  backend: string;
  cwd: string;
  model: string;
  effort: string;
  id: string;
  file?: string;
  piRoute?: string;
};

/** Serialize calls for one line-oriented Host channel even if the native client invokes concurrently. */
export function serialCalls() {
  let tail = Promise.resolve();
  return function run<T>(operation: () => Promise<T>) {
    const current = tail.then(operation);
    tail = current.then(() => {}, () => {});
    return current;
  };
}

export function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID');
  return value as ObjectValue;
}

export function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw Error('INVALID');
  return value;
}

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function validate(input: NativeInput) {
  if (input?.settings?.backend === 'pi' && !input.settings.piProfile &&
      (!input.settings.baseUrl || input.settings.baseUrl === 'https://pi.invalid')) throw Error('PI_PROFILE_MISSING');
  if (input.type !== 'start' || input.self?.kind !== 'agent' || input.activation?.kind !== 'activation' ||
      input.self.run !== input.activation.run || !Number.isSafeInteger(input.self.generation) ||
      input.self.generation < 1 || !Number.isSafeInteger(input.activation.generation) || input.activation.generation < 1)
    throw Error('INVALID');
  for (const value of [input.self.run, input.self.id, input.activation.id, input.prompt,
    input.settings.model, input.settings.effort, input.settings.apiKey]) text(value);
  if (!['codex', 'pi', 'dsh', 'freehand'].includes(input.settings.backend) ||
      !['tools-only', 'writable'].includes(input.settings.workspace)) throw Error('INVALID');
  const profile = input.settings.piProfile;
  if (profile !== undefined && (input.settings.backend !== 'pi' || !isAbsolute(text(profile?.directory)) ||
      !text(profile.provider).trim() || input.settings.apiKey !== 'local-sign-in' ||
      input.settings.baseUrl !== 'https://pi.invalid' || input.settings.localAuth)) throw Error('INVALID');
  const endpoint = new URL(input.settings.baseUrl);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) throw Error('INVALID');
  if (!Array.isArray(input.tools) || input.tools.length > 128) throw Error('INVALID');
  const names = new Set<string>();
  for (const tool of input.tools) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tool.name) || names.has(tool.name) ||
        typeof tool.description !== 'string') throw Error('INVALID');
    object(tool.inputSchema);
    names.add(tool.name);
  }
  for (const path of [input.settings.binary, input.settings.module])
    if (path !== undefined && !isAbsolute(path)) throw Error('INVALID');
}

export class StateStore {
  readonly directory: string;
  readonly owner: string;
  readonly cwd: string;
  readonly file: string;
  readonly piRoute?: string;
  readonly previous: NativeState | undefined;

  constructor(readonly input: NativeInput, home = process.env.HOME, cwd = process.cwd()) {
    const profile = input.settings.piProfile;
    if (profile) this.piRoute = digest([profile.directory, profile.provider]);
    this.cwd = realpathSync(cwd);
    if (!home || !isAbsolute(home)) throw Error('INVALID');
    this.owner = digest([input.self.run, input.self.id, input.self.generation]);
    this.directory = join(home, '.anyswarm-native', this.owner);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.file = join(this.directory, 'state.json');
    try {
      const saved = object(JSON.parse(readFileSync(this.file, 'utf8')));
      if (saved.owner !== this.owner || saved.cwd !== this.cwd || saved.backend !== input.settings.backend ||
          saved.piRoute !== this.piRoute || saved.model !== input.settings.model || saved.effort !== input.settings.effort)
        throw Error('CONFLICT');
      text(saved.id);
      this.previous = saved as NativeState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  save(id: string, file?: string) {
    text(id);
    const saved: NativeState = {
      owner: this.owner, cwd: this.cwd, backend: this.input.settings.backend,
      piRoute: this.piRoute, model: this.input.settings.model, effort: this.input.settings.effort, id,
      ...(file === undefined ? {} : { file }),
    };
    const next = this.file + '.next';
    writeFileSync(next, JSON.stringify(saved) + '\n', { mode: 0o600 });
    renameSync(next, this.file);
  }
}

/** JSON line transport. The enclosing ExecutionEnvironment owns process-tree cleanup. */
export class JsonLines {
  private readonly pending: ((value: ObjectValue | Error) => void)[] = [];
  private readonly queue: (ObjectValue | Error)[] = [];
  private ended = false;
  private readonly reader;

  constructor(stream: Readable) {
    this.reader = createInterface({ input: stream, crlfDelay: Infinity });
    this.reader.on('line', line => {
      try {
        if (Buffer.byteLength(line) > 16 * 1024 * 1024) throw Error('FULL');
        this.push(object(JSON.parse(line)));
      } catch { this.push(Error('INVALID')); }
    });
    this.reader.once('close', () => { this.ended = true; this.push(Error('UNAVAILABLE')); });
    stream.once('error', () => this.push(Error('UNAVAILABLE')));
  }

  private push(value: ObjectValue | Error) {
    const next = this.pending.shift();
    if (next) next(value);
    else this.queue.push(value);
  }

  async next(): Promise<ObjectValue> {
    const queued = this.queue.shift();
    const value = queued ?? (this.ended ? Error('UNAVAILABLE') : await new Promise<ObjectValue | Error>(resolve => this.pending.push(resolve)));
    if (value instanceof Error) throw value;
    return value;
  }

  close() { this.reader.close(); }
}

export class RpcProcess {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: JsonLines;
  private sequence = 0;
  private readonly responses = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private failure: Error | undefined;
  private readonly stopped: Promise<void>;
  onRequest: (message: ObjectValue) => Promise<unknown> = async () => { throw Error('DENIED'); };
  onNotice: (message: ObjectValue) => void = () => {};

  constructor(command: string, args: readonly string[], env: Record<string, string>, cwd?: string) {
    this.child = spawn(command, [...args], { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', TMPDIR: process.env.TMPDIR, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.resume();
    this.lines = new JsonLines(this.child.stdout);
    this.stopped = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.once('error', () => this.fail(Error('UNAVAILABLE')));
    this.child.stdin.on('error', () => this.fail(Error('UNAVAILABLE')));
    void this.listen().catch(() => this.fail(Error('UNAVAILABLE')));
  }

  private fail(error: Error) {
    this.failure = error;
    for (const { reject } of this.responses.values()) reject(error);
    this.responses.clear();
  }

  send(value: unknown) { this.child.stdin.write(JSON.stringify(value) + '\n'); }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.responses.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private async listen() {
    for (;;) {
      const frame = await this.lines.next();
      if (typeof frame.method === 'string') {
        if (frame.id !== undefined) {
          void this.onRequest(frame).then(result => this.send({ jsonrpc: '2.0', id: frame.id, result }), () =>
            this.send({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'Unavailable operation' } }));
        } else this.onNotice(frame);
      } else if (typeof frame.id === 'number') {
        const entry = this.responses.get(frame.id);
        if (entry) {
          this.responses.delete(frame.id);
          if (frame.error !== undefined) entry.reject(Object.assign(Error('UNAVAILABLE'),{rpcCode:typeof object(frame.error).code==='number'?object(frame.error).code:undefined}));
          else entry.resolve(frame.result);
        }
      }
    }
  }

  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1500);
    timer.unref();
    await this.stopped;
    clearTimeout(timer);
    this.lines.close();
  }
}
