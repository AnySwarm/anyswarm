import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

// Internal service endpoints are direct HTTP(S) URLs. Keep the caller's abort
// deadline across headers and body without fetch's separate five-minute limit.
export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string | number | string[] | undefined>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  maxResponseBytes?: number;
}

export interface HttpResponse {
  status: number | undefined;
  ok: boolean;
  text: string;
}

export class HttpResponseLimitError extends Error {
  constructor() { super('HTTP response exceeded its byte limit'); }
}

export function requestHttp(url: string | URL, { method = 'GET', headers, body, signal, maxResponseBytes }: HttpRequestOptions = {}): Promise<HttpResponse> {
  return new Promise((resolve: any, reject: any) => {
    const failed = (error: unknown) => reject(new TypeError('HTTP service transport failed', { cause: error }));
    const endpoint = new URL(url);
    const request = endpoint.protocol === 'https:' ? httpsRequest : endpoint.protocol === 'http:' ? httpRequest : null;
    if (!request) throw new TypeError('Service endpoint must use HTTP or HTTPS');
    const pending = request(endpoint, { method, headers, signal }, (response: any) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (maxResponseBytes !== undefined && bytes > maxResponseBytes) {
          reject(new HttpResponseLimitError());
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('error', failed);
      response.on('end', () => resolve({ status: response.statusCode,
        ok: response.statusCode! >= 200 && response.statusCode! < 300, text: Buffer.concat(chunks).toString('utf8') }));
    });
    pending.on('error', failed);
    pending.end(body);
  });
}
