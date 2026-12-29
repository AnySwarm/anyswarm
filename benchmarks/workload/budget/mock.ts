import { createServer } from 'node:http';
import { once } from 'node:events';
import type { Identity } from './index.ts';
import { BudgetLedger } from './index.ts';

type Reply = { costUnits: number; value: number };
export type MockUpstream = { readonly requests: readonly Identity[]; close(): Promise<void> };
const endpoints = new WeakMap<MockUpstream, string>();

/** The only transport factory binds its own fixed-response server to numeric loopback. */
export async function startMockUpstream(
  reply: (id: Identity) => Reply | Promise<Reply>,
): Promise<MockUpstream> {
  const requests: Identity[] = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/workload-mock') throw Error('invalid mock route');
      let body = '';
      for await (const part of request) {
        body += part.toString();
        if (Buffer.byteLength(body) > 2048) throw Error('mock input too large');
      }
      const identity = JSON.parse(body) as Identity;
      requests.push(structuredClone(identity));
      const result = await reply(identity);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ mock: 'workload-budget-v1', identity, ...result }));
    } catch {
      response.writeHead(400);
      response.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('mock failed to bind');
  const upstream: MockUpstream = {
    requests,
    async close() {
      endpoints.delete(upstream);
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
  endpoints.set(upstream, 'http://127.0.0.1:' + (address as { port: number }).port + '/workload-mock');
  return upstream;
}

/** Reserves durably before sending a single mock request. A caller cannot supply a URL. */
export async function simulateAttempt(
  ledger: BudgetLedger,
  upstream: MockUpstream,
  id: Identity,
  worstUnits: number,
  options: { nowMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ status: 'blocked' | 'unknown' | 'settled'; value?: number }> {
  const endpoint = endpoints.get(upstream);
  if (!endpoint || options.signal?.aborted || !ledger.reserve(id, worstUnits, options.nowMs))
    return { status: 'blocked' };
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      body: JSON.stringify(id),
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 1000)])
        : AbortSignal.timeout(options.timeoutMs ?? 1000),
    });
    if (!response.ok) throw Error('mock request failed');
    const result = (await response.json()) as Reply & { mock: string; identity: Identity };
    if (
      result.mock !== 'workload-budget-v1' ||
      JSON.stringify(result.identity) !== JSON.stringify(id) ||
      typeof result.value !== 'number' ||
      !Number.isFinite(result.value)
    )
      throw Error('invalid mock reply');
    if (!ledger.settle(id, result.costUnits)) throw Error('mock settlement failed');
    return { status: 'settled', value: result.value };
  } catch {
    ledger.unknown(id);
    return { status: 'unknown' };
  }
}
