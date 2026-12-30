import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Lease } from '../contracts/ports.js';
import type { Agent } from '../contracts/sdk.js';
import type { ExecutionEnvironment, SessionCommand } from '../contracts/session.js';
import type { Workspace } from './workspace.js';
import type { ProjectMount } from './remote.js';
import { relayVersion, requireValue } from './common.js';

/** @internal A single-resource HTTP service. The caller owns the listener and shutdown. */
export function createRelayServer(environment: ExecutionEnvironment, token: string, shared?: { project: Workspace; mount: ProjectMount }) {
  let lease: Lease | undefined;
  let owner: string | undefined;
  let active: AbortController | undefined;
  let latest = 0;
  let stops = 0;
  function advance(order: number) {
    requireValue(Number.isSafeInteger(order) && order > latest, 'CONFLICT');
    latest = order;
  }
  const replies = new Map<string, (value: string | undefined) => void>();
  const authentic = (header: string | undefined) => {
    const actual = Buffer.from(header ?? '');
    const wanted = Buffer.from(token);
    return actual.length === wanted.length && timingSafeEqual(actual, wanted);
  };
  async function body(request: AsyncIterable<Buffer>) {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let value = '', bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.byteLength;
      requireValue(bytes <= 16 * 1024 * 1024, 'FULL');
      value += decoder.decode(chunk, { stream: true });
    }
    return JSON.parse(value + decoder.decode());
  }
  const server = createServer(async (request, response) => {
    if (!authentic(request.headers['x-anyswarm-environment-token'] as string | undefined)) { response.writeHead(403).end(); return; }
    try {
      const url = new URL(request.url!, 'http://localhost');
      if (request.method === 'GET' && url.pathname === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version: relayVersion, project: shared?.mount, initialized: !!lease, active: !!active })); return;
      }
      if (request.method === 'POST' && url.pathname === '/init') {
        const data = await body(request) as { agent: Agent; requestId: string; project?: string };
        requireValue(data.project === shared?.mount.id, 'CONFLICT');
        const identity = JSON.stringify(data);
        requireValue(!owner || owner === identity, 'CONFLICT');
        owner = identity;
        const requestId = { requestId: data.requestId };
        const signal = AbortSignal.timeout(30_000);
        lease ??= shared
          ? await environment.provider.allocateInWorkspace!(data.agent, requestId, signal, shared.project)
          : await environment.provider.allocate(data.agent, requestId, signal);
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); return;
      }
      requireValue(lease, 'CONFLICT');
      if (request.method === 'POST' && url.pathname === '/execute') {
        const data = await body(request) as { id: string; order: number; command: SessionCommand; input: string; heartbeat?: boolean };
        requireValue(typeof data.id === 'string' && /^[a-f0-9-]{36}$/.test(data.id));
        // Another connection may have delivered a stop while this body was in flight.
        requireValue(!active && !stops && !response.destroyed, 'CONFLICT');
        advance(data.order);
        const controller = new AbortController();
        active = controller;
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        // Older clients only understand line/end. Opt in per execution.
        response.flushHeaders();
        const heartbeat = data.heartbeat === true ? setInterval(() => {
          if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain)
            response.write(JSON.stringify({ type:'heartbeat', id:data.id }) + '\n');
        }, 30000).unref() : undefined;
        response.on('close', () => {
          clearInterval(heartbeat);
          if (!response.writableEnded) controller.abort();
        });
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
        }).finally(() => { clearInterval(heartbeat); active = undefined; });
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
        const { order } = await body(request);
        advance(order);
        stops++;
        active?.abort();
        const result = await environment.stop(lease).finally(() => { stops--; });
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: result, order })); return;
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
  return {
    server,
    async close() {
      stops++;
      active?.abort();
      if (lease) await environment.stop(lease);
      server.closeAllConnections();
      server.close();
    },
  };
}
