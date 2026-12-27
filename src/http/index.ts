import { failure } from '../contracts/commands.js';
import type { Action, AttachedMedium } from '../contracts/ports.js';
import type { Json, Status } from '../contracts/sdk.js';

export interface HttpMediumOptions {
  /** A deployment-owned POST endpoint. Only loopback may use cleartext HTTP. */
  url: string;
  /** Optional same-origin GET endpoint for recovery, queried with ?operationId=... */
  statusUrl?: string;
  token?: string;
  operations: AttachedMedium['manifest'];
  /** Per request, including reading the response. Defaults to 5 seconds. */
  timeoutMs?: number;
  /** Per encoded request and decoded response. Defaults to 64 KiB. */
  maxBytes?: number;
}

function endpoint(address: string): URL {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw failure('INVALID');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.hash) throw failure('INVALID');
  return url;
}

const name = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value);

/**
 * Build a factory for HostOptions.attached. The endpoint owns its own state,
 * including idempotency. Only the Host can read secrets or choose a route.
 * Every POST returns {operationId, value}. An authoritative status endpoint
 * returns {operationId, state, effect, receiptRef}. Never replay a POST here.
 */
export function httpMedium(options: HttpMediumOptions): () => AttachedMedium {
  const { url, statusUrl, token, operations, timeoutMs = 5000, maxBytes = 65_536 } = options;
  const post = endpoint(url);
  const status = statusUrl === undefined ? undefined : endpoint(statusUrl);
  if ((status && status.origin !== post.origin) ||
      (token !== undefined && (typeof token !== 'string' || !/^[!-~]+$/.test(token))) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647 ||
      !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 65_536 ||
      !operations || !Object.keys(operations).length) throw failure('INVALID');

  const manifest = Object.freeze(Object.fromEntries(Object.entries(operations).map(([op, entry]) => {
    const { topic, effect } = entry;
    if (!name(op) || !name(topic) || (effect !== 'read' && effect !== 'write')) throw failure('INVALID');
    return [op, Object.freeze({ topic, effect })];
  })));

  function encode(action: Action) {
    const { medium, op, subject, generation, grantVersion, operationId, attemptId, input } = action;
    if (!Object.hasOwn(manifest, op)) throw failure('DENIED');
    const { topic } = manifest[op];
    const body = JSON.stringify({ operationId, attemptId, subject, generation, grantVersion, medium, op, topic, input });
    if (Buffer.byteLength(body) > maxBytes) throw failure('FULL');
    return body;
  }

  async function exchange(target: URL, operationId: string, signal: AbortSignal, body?: string) {
    const response = await fetch(target, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'Idempotency-Key': operationId } : {}),
      },
      redirect: 'error',
      cache: 'no-store',
      body, signal,
    });
    if (response.status !== 200 || !response.body ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      await response.body?.cancel();
      throw failure('UNKNOWN');
    }
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw failure('UNKNOWN');
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const reply = JSON.parse(text, (_key, value) => {
      if ((typeof value === 'number' && !Number.isFinite(value)) ||
          (token && typeof value === 'string' && (value === token || value.includes('Bearer ' + token))))
        throw failure('UNKNOWN');
      return value;
    }) as Record<string, Json>;
    if (reply?.operationId !== operationId || Object.hasOwn(reply, 'error')) throw failure('UNKNOWN');
    return reply;
  }

  return () => {
    const closing = new AbortController();
    const pending = new Set<Promise<unknown>>();
    async function send(target: URL, operationId: string, body?: string, caller?: AbortSignal) {
      if (closing.signal.aborted || caller?.aborted) throw failure('CLOSING');
      if (!name(operationId)) throw failure('INVALID');
      const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(timeoutMs), ...(caller ? [caller] : [])]);
      const request = exchange(target, operationId, signal, body);
      pending.add(request);
      try {
        return await request;
      } catch {
        // An endpoint failure or lost reply cannot disprove a remote write.
        throw failure('UNKNOWN', operationId);
      } finally {
        pending.delete(request);
      }
    }
    async function resolve(operationId: string): Promise<Status> {
      const target = new URL(status!);
      target.searchParams.set('operationId', operationId);
      const reply = await send(target, operationId);
      const { state, effect, receiptRef } = reply;
      // Do not discard a supplied (possibly contradictory) target or claim a
      // terminal result from a malformed, missing or provisional receipt.
      if (Object.keys(reply).length === 4 && typeof receiptRef === 'string' && receiptRef.trim() && receiptRef.length <= 256) {
        if (state === 'confirmed' && effect === 'committed') return { operationId, state, effect, receiptRef };
        if (state === 'rejected' && effect === 'not_committed') return { operationId, state, effect, receiptRef };
      }
      return { operationId, state: 'unknown', effect: 'unknown' };
    }
    return {
      capabilities: [],
      manifest,
      validate(action) { encode(action); },
      async invoke(action) {
        const { operationId, signal, op } = action;
        const reply = await send(post, operationId, encode(action), signal);
        const { effect } = manifest[op];
        if (!Object.hasOwn(reply, 'value')) throw failure('UNKNOWN', operationId);
        return { value: reply.value, effect: effect === 'read' ? 'none' : 'unverified' };
      },
      ...(status ? { resolve } : {}),
      async disconnect() {
        closing.abort();
        await Promise.allSettled(pending);
      },
    };
  };
}
