import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as backoff } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
}

type Ticket = { agent: string; activation: string; signal: AbortController; delivered: Set<string> };
export interface RequestReceipt {
  agent: string;
  activation: string;
  started: number;
  ended: number;
  model: string;
  effort: string;
  digest: string;
  tools: string[];
  results: { id: string; digest: string }[];
  actions: { id: string; name: string; digest: string }[];
  status: 'completed' | 'interrupted' | 'rejected' | 'incomplete';
  exchange: string;
  attempt: number;
  forwarded: boolean;
  terminal?: 'completed' | 'incomplete' | 'failed' | 'transient' | 'missing' | 'oversize';
  finalTextBytes?: number;
  http?: number;
  responseModel?: string;
  usage?: Record<string, number>;
}
export interface TrialRouteOptions {
  /** Private bridge gateway or loopback address. Never a wildcard bind. */
  listen: string;
  upstream: string;
  headers: Record<string, string>;
  model: string;
  effort: string;
  /** Scoped gateways whose team clock is owned by a separate original launcher. */
  startOnRequestMs?: number;
  observe(receipt: RequestReceipt): void;
}

function modelResult(receipt: RequestReceipt, raw: string) {
  let item;
  try { item = object(JSON.parse(raw)); } catch { return; }
  function remember(output: unknown) {
    const call = object(output);
    if (typeof call.call_id !== 'string' || typeof call.name !== 'string' ||
        receipt.actions.some(action => action.id === call.call_id)) return;
    receipt.actions.push({ id: call.call_id, name: call.name, digest: sha256(String(call.arguments ?? call.input ?? '')) });
  }
  if (item.type === 'response.output_item.done') remember(item.item);
  const result = item.response ? object(item.response) : item;
  const terminal = item.type === 'response.completed' || item.type === 'response.failed' ||
    item.type === 'response.incomplete' || item.type === 'error' || ['completed','failed','incomplete'].includes(String(item.status));
  if (!terminal || receipt.terminal) return;
  if (item.type === 'response.incomplete' || result.status === 'incomplete') receipt.terminal = 'incomplete';
  else if (item.type === 'error' || item.type === 'response.failed' || result.status === 'failed' || result.error) {
    const code = String(object(result.error).code ?? result.code ?? '');
    receipt.terminal = ['server_error','service_unavailable','rate_limit_exceeded'].includes(code) ? 'transient' : 'failed';
  } else receipt.terminal = 'completed';
  if (typeof result.model === 'string') receipt.responseModel = result.model;
  if (Array.isArray(result.output)) {
    result.output.forEach(remember);
    let size = 0;
    for (const item of result.output) {
      if (item?.type !== 'message' || item.role !== 'assistant' || item.phase === 'commentary' || !Array.isArray(item.content)) continue;
      for (const part of item.content) if (part?.type === 'output_text' && typeof part.text === 'string')
        size += Buffer.byteLength(part.text.trim());
    }
    receipt.finalTextBytes = size;
  }
  const usage = object(result.usage);
  if (typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number') {
    receipt.usage = { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens };
    const cached = object(usage.input_tokens_details).cached_tokens;
    if (typeof cached === 'number') receipt.usage.cached_tokens = cached;
  }
  if (receipt.terminal === 'completed') receipt.status = 'completed';
}

// Withhold every byte until the response completes. Otherwise an early tool
// delta can execute while a retry of the same model input is still possible.
async function collectResponse(result: Response, receipt: RequestReceipt, signal: AbortSignal) {
  const mime = result.headers.get('content-type') ?? '';
  if (!result.body || !result.ok || !/^(text\/event-stream|application\/json)\b/i.test(mime)) {
    receipt.status = 'rejected';
    await result.body?.cancel();
    return;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const bytes of result.body) {
    signal.throwIfAborted();
    if ((total += bytes.length) > 32 * 1024 * 1024) {
      receipt.terminal = 'oversize';
      return;
    }
    chunks.push(bytes);
  }
  const payload = Buffer.concat(chunks);
  const body = payload.toString('utf8');
  if (mime.startsWith('application/json')) modelResult(receipt, body);
  else for (const line of body.split('\n')) if (line.startsWith('data:')) modelResult(receipt, line.slice(5));
  receipt.terminal ??= 'missing';
  if (receipt.status === 'completed') return { mime, payload };
}

function transient(receipt: RequestReceipt) {
  if (receipt.forwarded || receipt.status === 'interrupted' || receipt.status === 'completed') return false;
  if (receipt.terminal) return receipt.terminal === 'missing' || receipt.terminal === 'transient';
  return !receipt.http || receipt.http === 200 && receipt.status === 'incomplete' ||
    [408,429,500,502,503,504].includes(receipt.http);
}

function tools(items: unknown): string[] {
  return Array.isArray(items) ? items.flatMap(item => {
    const tool = object(item);
    const name = tool.name ?? tool.type;
    if (typeof name !== 'string') return [];
    const names = [name, ...tools(tool.tools)];
    // Some Codex models receive a single native code tool with typed
    // declarations for the nested operations. Do not scan ordinary prompts.
    if (name === 'exec' && typeof tool.description === 'string') {
      for (const match of tool.description.matchAll(/^declare const tools: \{ ([\w$]+)\(/gm)) names.push(match[1]);
    }
    return names;
  }) : [];
}

export function advertisedTools(body: ObjectValue): string[] {
  const roster = tools(body.tools);
  if (Array.isArray(body.input)) for (const item of body.input) {
    if (object(item).type === 'additional_tools') roster.push(...tools(object(item).tools));
  }
  return [...new Set(roster)];
}

// Native FreeHand returns one or more MCP JSON results inside a bash reply.
// Record bounded hashes for the complete output and individual JSON lines.
export function outputDigests(output: string) {
  const values = new Set([sha256(output)]);
  if (output.endsWith(']') && output.includes('\n[exit ')) {
    for (const row of output.split('\n', 128)) {
      if (row.startsWith('[') || row.startsWith('{')) values.add(sha256(row));
    }
  }
  return [...values];
}

export function outputs(input: unknown, delivered: ReadonlySet<string> = new Set()): RequestReceipt['results'] {
  if (!Array.isArray(input)) return [];
  return input.flatMap(item => {
    if (!item || typeof item.call_id !== 'string' || !('output' in item) || delivered.has(item.call_id)) return [];
    const content = typeof item.output === 'string' ? item.output : JSON.stringify(item.output);
    const digests = new Set(outputDigests(content));
    if (Array.isArray(item.output)) for (const block of item.output) {
      const part = object(block);
      if (part.type === 'input_text' && typeof part.text === 'string') digests.add(sha256(part.text));
    }
    return [...digests].map(digest => ({ id: item.call_id, digest }));
  });
}

export async function trialRoute(options: TrialRouteOptions) {
  if (!options.listen || ['0.0.0.0', '::'].includes(options.listen)) throw Error('Choose a private route address');
  const endpoint = new URL(options.upstream);
  if (!['http:', 'https:'].includes(endpoint.protocol) || !endpoint.pathname.endsWith('/v1/responses') ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !options.model || !options.effort)
    throw Error('Invalid Responses route');
  const tickets = new Map<string, Ticket>();
  const live = new Set<Promise<void>>();
  const lifetime = new AbortController();
  let start: number | undefined;
  let deadline: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  const seal = () => {
    lifetime.abort();
    clearTimeout(timer);
  };
  function startWindow(durationMs: number) {
    if (lifetime.signal.aborted || start !== undefined || !Number.isSafeInteger(durationMs) ||
        durationMs < 1 || durationMs > 3_600_000) throw Error('Invalid work window');
    start = performance.now();
    deadline = start + durationMs;
    timer = setTimeout(seal, durationMs);
    return Date.now();
  }
  const accepts = () => {
    if (deadline !== undefined && performance.now() >= deadline) seal();
    return start !== undefined && !lifetime.signal.aborted;
  };

  const server = createServer((req, res) => {
    const send = (status: number) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(status).end();
    };
    async function forward() {
      if (req.method !== 'POST' || req.url !== '/v1/responses') return send(404);
      const bearer = req.headers.authorization ?? '';
      const ticket = bearer.startsWith('Bearer ') && tickets.get(bearer.slice(7));
      if (!ticket) return send(401);
      if (start === undefined && options.startOnRequestMs !== undefined && !lifetime.signal.aborted)
        startWindow(options.startOnRequestMs);
      if (!accepts()) return send(403);
      const disconnected = new AbortController();
      const signal = AbortSignal.any([disconnected.signal, ticket.signal.signal, lifetime.signal]);
      res.once('close', () => { if (!res.writableEnded) disconnected.abort(); });
      let body: ObjectValue;
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const data of req.iterator({ destroyOnReturn: false })) {
          if ((size += data.length) > 32 * 1024 * 1024) return send(413);
          chunks.push(data);
        }
        body = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        return send(400);
      }
      const reasoning = object(body.reasoning);
      if (body.model !== options.model || body.background || body.store ||
          (reasoning.effort !== undefined && reasoning.effort !== options.effort)) return send(400);
      body.store = false;
      body.reasoning = { ...reasoning, effort: options.effort };
      const payload = JSON.stringify(body);
      if (signal.aborted || !accepts()) return send(403);
      const exchange = randomUUID();
      const input = { agent: ticket.agent, activation: ticket.activation, exchange, model: options.model,
        effort: options.effort, digest: sha256(payload), tools: advertisedTools(body),
        results: outputs(body.input, ticket.delivered) };
      for (let attempt = 1; ; attempt++) {
        if (signal.aborted || !accepts()) return send(403);
        const receipt: RequestReceipt = { ...input, started: Date.now(), ended: 0, attempt, forwarded: false,
          status: 'incomplete', actions: [] };
        try {
          const response = await fetch(endpoint, {
            method: 'POST', body: payload, redirect: 'error', signal,
            headers: { ...options.headers, 'content-type': 'application/json',
              accept: body.stream ? 'text/event-stream' : 'application/json' },
          });
          receipt.http = response.status;
          const complete = await collectResponse(response, receipt, signal);
          if (complete && !signal.aborted && accepts()) {
            receipt.forwarded = true;
            res.writeHead(200, { 'content-type': complete.mime, 'cache-control': 'no-store' });
            res.end(complete.payload);
            for (const result of receipt.results) ticket.delivered.add(result.id);
            return;
          }
          if (signal.aborted) receipt.status = 'interrupted';
        } catch {
          receipt.status = signal.aborted ? 'interrupted' : 'incomplete';
        } finally {
          receipt.ended = Date.now();
          options.observe(receipt);
        }
        if (!transient(receipt) || attempt >= 3) return send(receipt.http === 429 ? 429 : 502);
        // One exchange can have several separately metered upstream attempts.
        // No attempt changes the input, member, route or shared deadline.
        await backoff(250 * attempt, undefined, { signal }).catch(() => {});
      }
    }
    const flow = forward().catch(() => { send(500); seal(); });
    live.add(flow);
    void flow.finally(() => live.delete(flow));
  });
  server.requestTimeout = 30_000;
  server.listen(0, options.listen);
  await once(server, 'listening');
  return {
    baseUrl: 'http://' + options.listen + ':' + (server.address() as AddressInfo).port + '/v1',
    signal: lifetime.signal,
    start: startWindow,
    remainingMs: () => accepts() ? Math.max(0, deadline! - performance.now()) : 0,
    issue(agent: string, activation: string) {
      if (!agent || !activation || lifetime.signal.aborted ||
          [...tickets.values()].some(t => t.activation === activation)) throw Error('Invalid activation');
      const token = randomBytes(32).toString('hex');
      tickets.set(token, { agent, activation, signal: new AbortController(), delivered: new Set() });
      return token;
    },
    revoke(activation: string) {
      for (const [token, ticket] of tickets) {
        if (ticket.activation === activation) {
          ticket.signal.abort();
          tickets.delete(token);
        }
      }
    },
    seal,
    async close() {
      seal();
      const stopped = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await stopped;
      await Promise.all(live);
      tickets.clear();
    },
  };
}
