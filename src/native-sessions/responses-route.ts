import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { NativeSettings } from '../contracts/session.js';
import type { StateStore } from './common.js';
import { checkShellTools } from './project-permissions.js';
import { providerProjection } from './projection.js';

/** One activation, one fixed explicit Responses endpoint. Never proxy arbitrary paths. */
export async function sharedResponsesRoute(settings: NativeSettings, store: StateStore,
  local?: { account: string; admitted(): { model: string; target: string } | undefined }) {
  const apiKey = randomUUID();
  const project = providerProjection(store, [
    [apiKey, '[credential]'],
    ...(local ? [
      [local.account, '[account]'], [settings.binary!, '[codex]'], [process.execPath, '[node]'],
    ] as [string, string][] : []),
  ]);
  const target = settings.baseUrl.replace(/\/$/, '') + '/responses';
  const server = createServer(async (req, res) => {
    const destination = local?.admitted();
    if (
      req.method !== 'POST' ||
      req.url !== '/responses' ||
      (local ? req.headers['x-anyswarm-route'] !== apiKey || !destination
        : req.headers.authorization !== 'Bearer ' + apiKey) ||
      req.headers['content-encoding']
    ) {
      res.writeHead(403).end();
      return;
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) throw Error('FULL');
        chunks.push(chunk);
      }
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (payload.model !== (destination?.model ?? settings.model)) throw Error('CONFLICT');
      if (local) checkShellTools(payload);
      const upstream = await fetch(destination ? destination.target + '/responses' : target, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          ...(local ? (req.headers.authorization ? { authorization: req.headers.authorization } : {})
            : { authorization: 'Bearer ' + settings.apiKey }),
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify(project(payload)),
      });
      res.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
      });
      if (upstream.body) await pipeline(upstream.body, res);
      else res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw Error('UNAVAILABLE');
  }
  return {
    baseUrl: 'http://127.0.0.1:' + address.port,
    apiKey,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
