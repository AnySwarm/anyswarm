import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { createHarnessSession, HarnessRpcClient, runProjectRpc, type Harness } from '@anyswarm/core';
import { lockPersonalState, privateDirectory, stateDirectory } from './location.js';

export async function observe({ cwd, signal }: { cwd: string; signal: AbortSignal }) {
  signal.throwIfAborted();
  const directory = stateDirectory(cwd);
  privateDirectory(directory);
  const socket = connect(join(directory, 'rpc'));
  let code: string | undefined;
  socket.on('error', (error: NodeJS.ErrnoException) => { code = error.code; });
  const session = new HarnessRpcClient({
    stdin: socket, stdout: socket, on: socket.on.bind(socket), off: socket.off.bind(socket),
  }, { timeoutMs: 3000 });
  const close = () => socket.destroy();
  signal.addEventListener('abort', close, { once: true });
  try { await session.ready; }
  catch (error) {
    close();
    signal.throwIfAborted();
    if (code === 'ENOENT' || code === 'ECONNREFUSED') return;
    throw error;
  } finally { signal.removeEventListener('abort', close); }
  return { session, close, traceRoot: join(directory, 'runs') };
}

export async function serve(definition: Harness, directory: string, launchDirectory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const release = lockPersonalState(directory);
  const path = join(directory, 'rpc');
  let session: ReturnType<typeof createHarnessSession> | undefined;
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.on('error', () => {}).once('close', () => clients.delete(socket));
    const write = (record: unknown) => {
      if (socket.destroyed || socket.writableLength > 1024 * 1024) { socket.destroy(); return Promise.resolve(); }
      return new Promise<void>(done => socket.write(JSON.stringify(record) + '\n', () => done()));
    };
    void runProjectRpc(session!, socket, write, launchDirectory, undefined, { detachOnDisconnect: true })
      .catch(() => {}).finally(() => socket.end());
  });
  server.maxConnections = 16;
  const stop = () => { void session?.stop({ requestId: randomUUID(), reason: 'personal-signal' }).catch(() => {}); };
  try {
    // The ownership lock fences this SDK version. Also recognize a live socket from an older candidate.
    const existing = await observe({ cwd: launchDirectory, signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]) });
    if (existing) { existing.close(); throw new Error('Personal already has a live observer socket.'); }
    try {
      const stat = lstatSync(path);
      if (!stat.isSocket() || stat.uid !== process.getuid?.()) throw new Error('Refusing to replace a foreign Personal socket path.');
      unlinkSync(path);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const cwd = join(directory, 'launch');
    mkdirSync(cwd, { mode: 0o700, recursive: true });
    session = createHarnessSession(definition, {
      launchDirectory: cwd, outputRoot: join(directory, 'reports'), lifetime: 'interactive', stopTimeoutMs: 55_000,
      clientCapabilities: { questions: true },
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    await session.start({ cwd, prompt: 'Run Personal GitHub inbox.' }, { requestId: randomUUID() });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(path, () => {
        server.removeListener('error', reject);
        server.on('error', stop);
        resolve();
      });
    });
    console.error(JSON.stringify({ event: 'personal_listening', at: new Date().toISOString() }));
    const result = await session.completion!;
    console.error(JSON.stringify({ event: 'personal_exit', outcome: result.outcome, reason: result.reason,
      cleanup: result.cleanup.status, at: new Date().toISOString() }));
  } finally {
    signal.removeEventListener('abort', stop);
    if (session?.completion) { stop(); await session.completion.catch(() => {}); }
    const disconnect = setTimeout(() => { for (const socket of clients) socket.destroy(); }, 1000);
    try { await new Promise<void>(done => server.close(() => done())); }
    finally { clearTimeout(disconnect); release(); }
  }
}
