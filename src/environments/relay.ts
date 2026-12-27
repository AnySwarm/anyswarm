// Trusted control service for one sandbox. The native command runs as a separate UID.
// Management credentials are erased from the environment before any child is launched.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Lease } from '../contracts/ports.js';
import type { Agent } from '../contracts/sdk.js';
import type { SessionCommand } from '../contracts/session.js';
import { localWorktree } from './local.js';
import { requireValue } from './common.js';

const token = process.env.ANYSWARM_ENV_TOKEN;
const port = Number(process.env.ANYSWARM_ENV_PORT ?? '49321');
requireValue(typeof token === 'string' && token.length >= 32);
requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
delete process.env.ANYSWARM_ENV_TOKEN;
const environment = localWorktree({ root: '/var/lib/anyswarm/leases', projectsRoot: '/workspace/projects', user: { uid: 1000, gid: 1000 }, maxBytes: 16 * 1024 * 1024 });
let lease: Lease | undefined;
let owner: string | undefined;
let active: AbortController | undefined;
const replies = new Map<string, (value: string | undefined) => void>();
const authentic = (header: string | undefined) => {
  const actual = Buffer.from(header ?? '');
  const wanted = Buffer.from(token);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
};
async function body(request: AsyncIterable<Buffer>) {
  let value = '';
  for await (const chunk of request) {
    value += chunk.toString('utf8');
    requireValue(Buffer.byteLength(value) <= 16 * 1024 * 1024, 'FULL');
  }
  return JSON.parse(value);
}
const server = createServer(async (request, response) => {
  if (!authentic(request.headers['x-anyswarm-environment-token'] as string | undefined)) { response.writeHead(403).end(); return; }
  try {
    const url = new URL(request.url!, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version: 1, initialized: !!lease, active: !!active })); return;
    }
    if (request.method === 'POST' && url.pathname === '/init') {
      const data = await body(request) as { agent: Agent; requestId: string };
      const identity = JSON.stringify(data);
      requireValue(!owner || owner === identity, 'CONFLICT');
      owner = identity;
      lease ??= await environment.provider.allocate(data.agent, { requestId: data.requestId }, AbortSignal.timeout(30_000));
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); return;
    }
    requireValue(lease, 'CONFLICT');
    if (request.method === 'POST' && url.pathname === '/execute') {
      requireValue(!active, 'CONFLICT');
      const data = await body(request) as { id: string; command: SessionCommand; input: string };
      requireValue(typeof data.id === 'string' && /^[a-f0-9-]{36}$/.test(data.id));
      const controller = new AbortController();
      active = controller;
      response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      response.on('close', () => { if (!response.writableEnded) controller.abort(); });
      let sequence = 0;
      const result = await environment.execute(lease, data.command, {
        signal: controller.signal, input: data.input,
        async onLine(line) {
          const id = data.id + ':' + sequence++;
          const reply = Promise.withResolvers<string | undefined>();
          replies.set(id, reply.resolve);
          const abort = () => reply.resolve(undefined);
          controller.signal.addEventListener('abort', abort, { once: true });
          if (controller.signal.aborted) abort();
          response.write(JSON.stringify({ type: 'line', id, line }) + '\n');
          try { return await reply.promise; }
          finally { replies.delete(id); controller.signal.removeEventListener('abort', abort); }
        },
      });
      active = undefined;
      if (!response.destroyed) response.end(JSON.stringify({ type: 'end', status: result }) + '\n');
      return;
    }
    if (request.method === 'POST' && url.pathname === '/reply') {
      const data = await body(request) as { id: string; line?: string };
      const resolve = replies.get(data.id);
      requireValue(resolve && (data.line === undefined || typeof data.line === 'string'), 'CONFLICT');
      replies.delete(data.id);
      resolve(data.line);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); return;
    }
    if (request.method === 'POST' && url.pathname === '/stop') {
      active?.abort();
      const result = await environment.stop(lease);
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: result })); return;
    }
    if (request.method === 'POST' && url.pathname === '/read') {
      const data = await body(request) as { path: string; maxBytes: number };
      const bytes = await environment.readFile(lease, data.path, data.maxBytes);
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(bytes); return;
    }
    response.writeHead(404).end();
  } catch {
    if (!response.headersSent) response.writeHead(409).end();
    else response.destroy();
  }
});
server.requestTimeout = 0;
server.listen(port, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  active?.abort();
  void (async () => {
    if (lease) await environment.stop(lease);
    server.closeAllConnections();
    server.close();
  })();
});
