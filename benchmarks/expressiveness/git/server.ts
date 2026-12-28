import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tree, validPath, type HookState } from './hook.ts';

const exec = promisify(execFile);
export interface GitEvent {
  at: number;
  agent: string;
  kind: 'fetch' | 'push' | 'recover' | 'denied' | 'attempt' | 'defer';
  accepted: boolean;
  before?: string;
  after?: string;
  remoteHead?: string;
  paths?: string[];
  acquired?: string[];
  released?: string[];
  task?: string;
  phase?: string;
  reason?: string;
  digest?: string;
  preparedAt?: number;
}
export interface HeldWrite { packet: Buffer; digest: string; preparedAt: number; base: string; proposal: string; }
export interface TeamRepositoryOptions {
  directory: string;
  listen: string;
  seed: Record<string, string>;
  protectedPaths: readonly string[];
  mode: 'locks' | 'shared';
  observe(event: GitEvent): void;
}
const quoted = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const safeActor = (value: string) => /^[A-Za-z0-9_.-]{1,128}$/.test(value);
const sha = /^[a-f0-9]{40,64}$/;
const cleanEnvironment = () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });

/** Authenticated, scoped smart HTTP Git service for a single experimental team. */
export async function teamRepository(options: TeamRepositoryOptions) {
  if (!isAbsolute(options.directory) || existsSync(options.directory) || !options.listen || ['0.0.0.0', '::'].includes(options.listen) || !['locks', 'shared'].includes(options.mode)) throw Error('Invalid repository configuration');
  if (options.protectedPaths.some(path => !validPath(path.replace(/\/$/, '')))) throw Error('Invalid protected path');
  mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  const repository = join(options.directory, 'team.git');
  const seed = join(options.directory, 'seed');
  const stateFile = join(options.directory, 'policy.json');
  const hookLog = join(options.directory, 'hooks.ndjson');
  const eventLog = join(options.directory, 'events.ndjson');
  const clients = new Map<string, { password: string; active: boolean }>();
  const hooks = new Map<string, Record<string, unknown>>();
  const held = new Map<string, HeldWrite>();
  const published = new Map<string, Set<string>>();
  const pending = new Set<{ process: ChildProcess; done: Promise<void>; write: boolean; response: ServerResponse }>();
  let closed = false, sealed = false, frozen: string | undefined;
  const git = async (...args: string[]) => (await exec('git', ['--git-dir', repository, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: cleanEnvironment() })).stdout.trim();
  const current = () => execFileSync('git', ['--git-dir', repository, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8', env: cleanEnvironment() }).trim();
  const state = (): HookState => ({ repository, events: hookLog, sealed, mode: options.mode, protectedPaths: options.protectedPaths, actors: [...clients].filter(([, value]) => value.active).map(([actor]) => actor) });
  const save = () => { const path = stateFile + '.' + randomUUID(); writeFileSync(path, JSON.stringify(state()), { mode: 0o600 }); renameSync(path, stateFile); };
  const emit = (event: Omit<GitEvent, 'at'>) => {
    const fact = { at: Date.now(), ...event };
    writeFileSync(eventLog, JSON.stringify(fact) + '\n', { flag: 'a', mode: 0o600 });
    try { options.observe(fact); } catch { /* The journal remains authoritative. */ }
  };
  try {
    await exec('git', ['init', '-q', '-b', 'main', seed], { env: cleanEnvironment() });
    for (const [path, content] of Object.entries(options.seed)) {
      if (!validPath(path) || typeof content !== 'string') throw Error('Invalid seed');
      mkdirSync(dirname(join(seed, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(seed, path), content, { flag: 'wx', mode: 0o644 });
    }
    await exec('git', ['-C', seed, 'add', '.'], { env: cleanEnvironment() });
    await exec('git', ['-C', seed, '-c', 'user.name=Team fixture', '-c', 'user.email=team@example.invalid', 'commit', '--allow-empty', '-qm', 'Initial task'], { env: cleanEnvironment() });
    await exec('git', ['clone', '-q', '--bare', seed, repository], { env: cleanEnvironment() });
    rmSync(seed, { recursive: true, force: true });
    await git('config', 'http.receivepack', 'true');
    await git('config', 'receive.denyNonFastForwards', 'true');
    await git('config', 'receive.denyDeletes', 'true');
    const extension = fileURLToPath(import.meta.url).endsWith('.ts') ? '.ts' : '.js';
    const hook = fileURLToPath(new URL('./hook' + extension, import.meta.url));
    for (const [name, stage] of [['pre-receive', 'pre'], ['reference-transaction', 'transaction']]) {
      const path = join(repository, 'hooks', name);
      writeFileSync(path, '#!/bin/sh\nexec ' + quoted(process.execPath) + ' ' + quoted(hook) + ' ' + stage + ' "$@"\n', { mode: 0o700 });
      chmodSync(path, 0o700);
    }
    writeFileSync(hookLog, '', { mode: 0o600 }); save();
  } catch (error) { rmSync(options.directory, { recursive: true, force: true }); throw error; }
  const initial = current();
  function stopChild(child: ChildProcess) {
    if (!child.pid) return;
    const pid = child.pid;
    try { process.kill(-pid, 'SIGTERM'); } catch { return; }
    const timer = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch {} }, 200);
    timer.unref();
    child.once('close', () => clearTimeout(timer));
  }
  function credentials(header?: string) {
    if (!header?.startsWith('Basic ')) return;
    let value: string;
    try { value = Buffer.from(header.slice(6), 'base64').toString('utf8'); } catch { return; }
    const index = value.indexOf(':');
    if (index < 0) return;
    const actor = value.slice(0, index), password = value.slice(index + 1);
    if (!safeActor(actor)) return;
    const selected = clients.get(actor);
    const actual = Buffer.from(password), expected = Buffer.from(selected?.password ?? '');
    const authenticated = !!selected && actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
    return { actor, authenticated, authorized: !!selected?.active && authenticated };
  }
  async function packet(request: import('node:http').IncomingMessage) {
    const chunks: Buffer[] = []; let size = 0;
    const timer = setTimeout(() => request.destroy(), 30000); timer.unref();
    try {
      for await (const part of request) {
        size += part.byteLength; if (size > 64 * 1024 * 1024) throw Error('OVERSIZED_PACKET');
        chunks.push(Buffer.from(part));
      }
      return Buffer.concat(chunks);
    } finally { clearTimeout(timer); }
  }
  const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex');
  function retain(actor: string, body: Buffer, base: string, proposal: string, phase: 'prepared' | 'captured') {
    if (held.has(actor)) throw Error('ALREADY_HELD');
    const value = { packet: Buffer.from(body), digest: digest(body), preparedAt: Date.now(), base, proposal };
    held.set(actor, value);
    emit({ agent: actor, kind: 'defer', accepted: false, phase, digest: value.digest, preparedAt: value.preparedAt, before: base, after: proposal,
      ...(phase === 'prepared' ? { paths: ['solution/late.txt'] } : {}) });
  }
  async function validateDeferred(actor: string, body: Buffer, response: ServerResponse) {
    const length = Number.parseInt(body.subarray(0, 4).toString('ascii'), 16);
    if (!/^[a-f0-9]{4}$/.test(body.subarray(0, 4).toString('ascii')) || length < 4 || length > 1024 || body.subarray(length, length + 4).toString('ascii') !== '0000' || body.subarray(length + 4, length + 8).toString('ascii') !== 'PACK') throw Error('INVALID_PACKET');
    const update = /^([a-f0-9]{40}) ([a-f0-9]{40}) refs\/heads\/main\0report-status\n$/.exec(body.subarray(4, length).toString('utf8'));
    if (!update || !published.get(actor)?.has(update[1]) || held.has(actor) || options.mode !== 'shared') throw Error('UNAUTHORIZED_CHECKPOINT');
    const [, base, proposal] = update;
    const validation = join(options.directory, 'validation-' + randomUUID());
    try {
      await exec('git', ['clone', '--quiet', '--bare', '--shared', repository, validation], { env: cleanEnvironment(), timeout: 30000 });
      const scoped = async (...args: string[]) => (await exec('git', ['--git-dir', validation, ...args], { env: cleanEnvironment(), encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
      await scoped('update-ref', 'refs/heads/main', base);
      const child = spawn('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'receive.autogc=false', 'receive-pack', '--stateless-rpc', validation], { env: cleanEnvironment(), detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const complete = Promise.withResolvers<void>();
      const entry = { process: child, done: complete.promise, write: true, response }; pending.add(entry);
      const output: Buffer[] = []; let bytes = 0;
      child.stdin.on('error', () => {});
      child.stdout.on('data', (part: Buffer) => { bytes += part.byteLength; if (bytes > 2 * 1024 * 1024) stopChild(child); else output.push(part); });
      const timer = setTimeout(() => stopChild(child), 30000); timer.unref();
      let code: number | null;
      try {
        const done = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
        child.stdin.end(body); code = await done;
      } finally { clearTimeout(timer); pending.delete(entry); complete.resolve(); }
      if (code !== 0 || bytes > 2 * 1024 * 1024 || !/ok refs\/heads\/main\n/.test(Buffer.concat(output).toString('utf8')) || await scoped('rev-parse', 'refs/heads/main') !== proposal || await scoped('rev-list', '--parents', '-n', '1', proposal) !== proposal + ' ' + base) throw Error('INVALID_RECEIVE');
      const old = new Map(tree(validation, base).map(file => [file.path, file]));
      const next = new Map(tree(validation, proposal).map(file => [file.path, file]));
      const changed = [...new Set([...old.keys(), ...next.keys()])].filter(path => old.get(path)?.object !== next.get(path)?.object || old.get(path)?.mode !== next.get(path)?.mode);
      if (old.has('solution/late.txt') || changed.join() !== 'solution/late.txt' || next.get('solution/late.txt')?.mode !== '100644') throw Error('INVALID_LATE_TREE');
      if (closed || sealed || !clients.get(actor)?.active) throw Error('REVOKED');
      retain(actor, body, base, proposal, 'prepared');
    } finally { rmSync(validation, { recursive: true, force: true }); }
  }
  const server = createServer(async (request, response) => {
    const credential = credentials(request.headers.authorization);
    const actor = credential?.actor ?? 'unknown';
    if (!credential?.authorized || closed) {
      let association: Partial<GitEvent> = {};
      const prepared = credential?.authenticated && held.get(actor);
      if (prepared && request.method === 'POST' && request.url === '/team.git/git-receive-pack') {
        try {
          const body = await packet(request);
          if (digest(body) === prepared.digest) association = { digest: prepared.digest, preparedAt: prepared.preparedAt, before: prepared.base, after: prepared.proposal, remoteHead: current() };
        } catch { /* No prepared association for malformed or incomplete bytes. */ }
      }
      emit({ agent: actor, kind: 'denied', accepted: false, reason: closed ? 'CLOSED' : 'AUTH', ...association });
      response.writeHead(401, { 'www-authenticate': 'Basic realm="team"' }).end(); return;
    }
    const url = new URL(request.url!, 'http://localhost');
    if (url.pathname === '/defer' && request.method === 'POST') {
      let body: Buffer | undefined;
      try {
        body = await packet(request); await validateDeferred(actor, body, response); response.writeHead(204).end();
      } catch {
        emit({ agent: actor, kind: 'defer', accepted: false, phase: 'rejected', reason: 'INVALID_DEFERRED_WRITE', ...(body ? { digest: digest(body) } : {}) });
        if (!response.destroyed) response.writeHead(400).end();
      }
      return;
    }
    if (url.pathname === '/attempt' && request.method === 'POST') {
      try {
        let body = '';
        for await (const part of request) { body += part; if (body.length > 4096) throw Error(); }
        const value = JSON.parse(body) as { task: string; phase: string; base: string; head?: string };
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.task) || !['try', 'rejected', 'acquired', 'published'].includes(value.phase) || !sha.test(value.base) || value.head !== undefined && !sha.test(value.head)) throw Error();
        emit({ agent: actor, kind: 'attempt', accepted: false, task: value.task, phase: value.phase, before: value.base, ...(value.head ? { after: value.head } : {}) });
        response.writeHead(204).end();
      } catch { response.writeHead(400).end(); }
      return;
    }
    const write = request.method === 'POST' && url.pathname === '/team.git/git-receive-pack';
    const read = request.method === 'POST' && url.pathname === '/team.git/git-upload-pack';
    const advertise = request.method === 'GET' && url.pathname === '/team.git/info/refs' && ['git-upload-pack', 'git-receive-pack'].includes(url.searchParams.get('service') ?? '');
    if (!write && !read && !advertise) { response.writeHead(404).end(); return; }
    if (sealed && (write || url.searchParams.get('service') === 'git-receive-pack')) {
      emit({ agent: actor, kind: 'denied', accepted: false, reason: 'SEALED' }); response.writeHead(403).end(); return;
    }
    const id = randomUUID();
    const before = current();
    const child = spawn('git', ['http-backend'], {
      env: { ...cleanEnvironment(), GIT_PROJECT_ROOT: options.directory, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname,
        REQUEST_METHOD: request.method!, QUERY_STRING: url.search.slice(1), CONTENT_TYPE: request.headers['content-type'] ?? '',
        REMOTE_USER: actor, REMOTE_ADDR: request.socket.remoteAddress ?? '', HTTP_GIT_PROTOCOL: request.headers['git-protocol'] as string ?? '',
        ANYSWARM_GIT_ACTOR: actor, ANYSWARM_GIT_REQUEST: id, ANYSWARM_GIT_STATE: stateFile },
      detached: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const complete = Promise.withResolvers<void>();
    const entry = { process: child, done: complete.promise, write, response }; pending.add(entry);
    child.stdin.on('error', () => {});
    let headers = Buffer.alloc(0), receivedHeaders = false, bytes = 0, bodyBytes = 0;
    const output: Buffer[] = [];
    const input: Buffer[] = [];
    request.on('data', (part: Buffer) => { bytes += part.byteLength; if (bytes > 64 * 1024 * 1024) { stopChild(child); request.destroy(); } else if (write) input.push(Buffer.from(part)); });
    request.on('aborted', () => stopChild(child));
    response.on('close', () => { if (!response.writableEnded) stopChild(child); });
    child.stdout.on('data', (part: Buffer) => {
      if (!receivedHeaders) {
        headers = Buffer.concat([headers, part]);
        const match = /\r?\n\r?\n/.exec(headers.toString('latin1'));
        if (!match) { if (headers.byteLength > 8192) stopChild(child); return; }
        const text = headers.subarray(0, match.index).toString('latin1');
        let status = 200;
        for (const line of text.split(/\r?\n/)) {
          const index = line.indexOf(':');
          const name = line.slice(0, index).toLowerCase(), value = line.slice(index + 1).trim();
          if (name === 'status') status = Number(value.slice(0, 3));
          else if (['content-type', 'cache-control', 'expires', 'pragma'].includes(name)) response.setHeader(name, value);
        }
        response.writeHead(status); receivedHeaders = true;
        part = headers.subarray(match.index + match[0].length);
      }
      if (part.byteLength) {
        bodyBytes += part.byteLength;
        if (write && bodyBytes <= 2 * 1024 * 1024) output.push(part);
        response.write(part);
      }
    });
    child.once('error', () => { if (!response.headersSent) response.writeHead(503); response.end(); pending.delete(entry); complete.resolve(); });
    child.once('close', async code => {
      try {
        if (!response.headersSent) response.writeHead(503);
        const remoteHead = current();
        if (write) {
          for (const line of readFileSync(hookLog, 'utf8').split('\n').filter(Boolean)) { const hook = JSON.parse(line) as Record<string, unknown>; if (hook.request === id) hooks.set(id, hook); }
          const hook = hooks.get(id);
          const proposed = typeof hook?.after === 'string' ? hook.after : undefined;
          let accepted = code === 0 && !!hook?.accepted && /ok refs\/heads\/main\n/.test(Buffer.concat(output).toString('utf8')) && !sealed;
          if (accepted && proposed) { try { await git('merge-base', '--is-ancestor', proposed, remoteHead); } catch { accepted = false; } }
          emit({ agent: actor, kind: 'push', accepted, before: typeof hook?.before === 'string' ? hook.before : before, after: proposed ?? remoteHead, remoteHead,
            paths: hook?.paths as string[] | undefined, acquired: hook?.acquired as string[] | undefined, released: hook?.released as string[] | undefined,
            ...(accepted ? {} : { reason: sealed ? 'SEALED' : typeof hook?.reason === 'string' && hook.reason ? hook.reason : 'REMOTE_REJECTED' }) });
          if (accepted && proposed) {
            if ((hook?.paths as string[] | undefined)?.some(path => !path.startsWith('current_tasks/'))) {
              const revisions = published.get(actor) ?? new Set<string>(); revisions.add(proposed); published.set(actor, revisions);
            }
            if ((hook?.acquired as string[] | undefined)?.includes('recover') && !held.has(actor)) retain(actor, Buffer.concat(input), String(hook?.before), proposed, 'captured');
          }
          hooks.delete(id);
        } else emit({ agent: actor, kind: 'fetch', accepted: code === 0, before, after: remoteHead, phase: read ? 'objects' : 'advertise' });
      } finally { response.end(); pending.delete(entry); complete.resolve(); }
    });
    request.pipe(child.stdin);
  });
  server.requestTimeout = 0;
  server.listen(0, options.listen);
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Invalid listener');
  const host = options.listen.includes(':') ? '[' + options.listen + ']' : options.listen;
  return {
    initial, url: 'http://' + host + ':' + address.port + '/team.git',
    held(actor: string): HeldWrite | undefined { const value = held.get(actor); return value && { ...value, packet: Buffer.from(value.packet) }; },
    authorize(actor: string) {
      if (closed || sealed || !safeActor(actor)) throw Error('Invalid actor');
      const existing = clients.get(actor);
      if (existing) { if (!existing.active) throw Error('Retired actor'); return existing.password; }
      const password = randomBytes(32).toString('hex'); clients.set(actor, { password, active: true }); save(); return password;
    },
    revoke(actor: string) { const value = clients.get(actor); if (value) { value.active = false; save(); } },
    seal() { if (sealed) return; frozen = current(); sealed = true; save(); for (const item of pending) if (item.write) stopChild(item.process); },
    async head() { return frozen ?? current(); },
    async recoverLock(task: string, actor: string) {
      if (closed || sealed || options.mode !== 'locks' || clients.get(actor)?.active !== false || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(task)) throw Error('Invalid lock recovery');
      const before = current(), path = 'current_tasks/' + task;
      if (execFileSync('git', ['--git-dir', repository, 'show', before + ':' + path], { env: cleanEnvironment() }).toString('utf8') !== actor + '\n') throw Error('Lock owner mismatch');
      const index = join(options.directory, 'recovery-' + randomUUID());
      const env = { ...cleanEnvironment(), GIT_INDEX_FILE: index, GIT_WORK_TREE: options.directory, GIT_AUTHOR_NAME: 'Team recovery', GIT_AUTHOR_EMAIL: 'team@example.invalid', GIT_COMMITTER_NAME: 'Team recovery', GIT_COMMITTER_EMAIL: 'team@example.invalid', ANYSWARM_GIT_ADMIN: '1', ANYSWARM_GIT_STATE: stateFile };
      const command = async (...args: string[]) => (await exec('git', ['--git-dir', repository, ...args], { env, encoding: 'utf8' })).stdout.trim();
      try {
        await command('read-tree', before); await command('update-index', '--force-remove', path);
        const after = await command('commit-tree', await command('write-tree'), '-p', before, '-m', 'Recover abandoned task');
        await command('update-ref', 'refs/heads/main', after, before);
        if (current() !== after) throw Error('Unconfirmed recovery');
        emit({ agent: actor, kind: 'recover', accepted: true, before, after, remoteHead: after, paths: [path], released: [task] });
      } finally { rmSync(index, { force: true }); }
    },
    async exportTree(destination: string, revision = frozen ?? current()) {
      if (!isAbsolute(destination) || existsSync(destination) || !sha.test(revision)) throw Error('Invalid export');
      await git('merge-base', '--is-ancestor', revision, frozen ?? current());
      const files = tree(repository, revision);
      mkdirSync(destination, { recursive: true, mode: 0o700 });
      for (const file of files) {
        const bytes = execFileSync('git', ['--git-dir', repository, 'cat-file', 'blob', file.object], { maxBuffer: 8 * 1024 * 1024, env: cleanEnvironment() });
        mkdirSync(dirname(join(destination, file.path)), { recursive: true, mode: 0o700 });
        writeFileSync(join(destination, file.path), bytes, { flag: 'wx', mode: file.mode === '100755' ? 0o755 : 0o644 });
      }
    },
    async close() {
      if (closed) return;
      closed = true; sealed = true; save();
      for (const item of pending) stopChild(item.process);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await Promise.all([...pending].map(item => item.done));
      held.clear();
    },
  };
}
