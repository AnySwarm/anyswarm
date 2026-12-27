import type { Json } from '../contracts/sdk.js';
import { stableStringify } from '../protocol/stable-json.js';

export interface Route {
  /** Fixed, trusted, synchronous JSON model endpoint. Cleartext is only for loopback tests. */
  url: string;
  model: string;
  token?: string;
  /** Trusted upper bound in total tokens per request, including input and hidden work. */
  reserveUnits: number;
  /** Optional independent provider lookup. Never resubmit the model call. */
  resolve?: (operationId: string, signal: AbortSignal) => Promise<Resolution>;
}

export type Resolution =
  | { operationId: string; state: 'finished'; units: number | null }
  | { operationId: string; state: 'notStarted' | 'unknown' };

/** @internal */
export function copyRoute(input: Route): Readonly<Route> {
  try {
    // Read each deployment field once, including prototype accessors. Validate
    // this immutable snapshot rather than one value and later use another.
    const { url: address, model, token, reserveUnits, resolve } = input;
    const url = new URL(address);
    const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      !(url.protocol === 'https:' || (loopback && url.protocol === 'http:')) ||
      url.username ||
      url.password ||
      url.hash ||
      !model ||
      typeof model !== 'string' ||
      (token !== undefined && (typeof token !== 'string' || !/^[!-~]+$/.test(token))) ||
      (resolve !== undefined && typeof resolve !== 'function')
    )
      throw Error();
    return Object.freeze({ url: url.href, model, token, reserveUnits, resolve: resolve?.bind(input) });
  } catch {
    throw new TypeError('Invalid model route');
  }
}

// Canonicalize and snapshot before queuing. A queued caller cannot change the
// model or opt into streaming or asynchronous execution after admission.
/** @internal */
export function encode(route: Route, input: Readonly<Record<string, Json>>, limit: number): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error();
  const data = JSON.parse(
    JSON.stringify(input, (_key, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) throw Error();
      if (typeof v === 'undefined' || typeof v === 'function' || typeof v === 'symbol') throw Error();
      return v;
    }),
  );
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
  for (const name of ['model', 'stream', 'background']) {
    if (Object.hasOwn(data, name)) throw Error();
  }
  const body = stableStringify({ ...data, model: route.model, stream: false });
  if (Buffer.byteLength(body) > limit) throw Error();
  return body;
}

/** @internal A transport error never proves that the server did not start work. */
export async function send(
  route: Route,
  body: string,
  operationId: string,
  signal: AbortSignal,
  limit: number,
): Promise<{ value: Json; units: number | null }> {
  const response = await fetch(route.url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': operationId,
      ...(route.token ? { Authorization: 'Bearer ' + route.token } : {}),
    },
    body,
    signal,
  });
  if (response.status !== 200 || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw Error();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error();
    chunks.push(chunk);
  }
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== 'object' ||
    value.error ||
    (value.status !== undefined && value.status !== 'completed')
  )
    throw Error();
  const used = value.usage?.total_tokens;
  return { value, units: Number.isSafeInteger(used) && used >= 0 ? used : null };
}
