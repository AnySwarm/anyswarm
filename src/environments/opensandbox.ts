import { createHash } from 'node:crypto';
import type { Json } from '../contracts/sdk.js';
import type { ExecutionEnvironment } from '../contracts/session.js';
import { requireValue } from './common.js';
import { remoteEnvironment, type RemoteEnvironmentOptions, type RemoteResource } from './remote.js';

export interface OpenSandboxEnvironmentOptions extends RemoteEnvironmentOptions {
  endpoint: string;
  apiKey?: string;
  image: string;
  timeoutSeconds?: number;
  relayCommand?: readonly string[];
  port?: number;
  /** Explicit egress policy accepted by this OpenSandbox deployment. */
  networkPolicy?: Json;
  resources?: { cpu?: string; memory?: string };
}
type Sandbox = { id: string; metadata?: Record<string, string>; status?: { state?: string } };

/** OpenSandbox lifecycle and authenticated server-proxy transport. No SDK package is required. */
export function openSandboxEnvironment(options: OpenSandboxEnvironmentOptions): ExecutionEnvironment {
  const endpoint = new URL(options.endpoint);
  requireValue(['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
  requireValue(endpoint.protocol === 'https:' || ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname), 'DENIED');
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '').replace(/\/v1$/, '') + '/v1';
  const root = endpoint.href.replace(/\/$/, '');
  requireValue(typeof options.image === 'string' && options.image.length > 0 && !options.image.includes('\0'));
  const timeout = options.timeoutSeconds ?? 7200;
  requireValue(Number.isSafeInteger(timeout) && timeout >= 60 && timeout <= 86400);
  const command = options.relayCommand ?? ['/usr/bin/node', '/opt/anyswarm/dist/src/environments/relay.js'];
  requireValue(command.length > 0 && command.every(value => typeof value === 'string' && !value.includes('\0')));
  const port = options.port ?? 49321;
  requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
  const headers: Record<string, string> = options.apiKey ? { 'OPEN-SANDBOX-API-KEY': options.apiKey } : {};
  async function api(path: string, method = 'GET', body?: unknown, signal = AbortSignal.timeout(30000)) {
    return await fetch(root + path, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal });
  }
  async function info(id: string): Promise<Sandbox | undefined> {
    const response = await api('/sandboxes/' + encodeURIComponent(id));
    if (response.status === 404) return undefined;
    requireValue(response.ok, 'UNAVAILABLE');
    return await response.json() as Sandbox;
  }
  const endpointHeaders = new Map<string, Record<string, string>>();
  async function resource(id: string): Promise<RemoteResource> {
    const response = await api('/sandboxes/' + encodeURIComponent(id) + '/endpoints/' + port + '?use_server_proxy=true');
    requireValue(response.ok, 'UNAVAILABLE');
    const value = await response.json() as { endpoint: string; headers?: Record<string, string> };
    const url = new URL(/^[a-z]+:\/\//.test(value.endpoint) ? value.endpoint : 'http://' + value.endpoint);
    requireValue(url.origin === endpoint.origin && url.pathname.startsWith(endpoint.pathname + '/sandboxes/' + encodeURIComponent(id) + '/proxy/' + port), 'DENIED');
    endpointHeaders.set(id, { ...headers, ...value.headers });
    return { id, url: url.href.replace(/\/$/, '') };
  }
  return remoteEnvironment(options, {
    kind: 'opensandbox-environment-v1',
    configuration: createHash('sha256').update(JSON.stringify([root, options.image, command, port, options.networkPolicy, options.resources])).digest('hex'),
    async headers(target) {
      if (!endpointHeaders.has(target.id)) await resource(target.id);
      return endpointHeaders.get(target.id)!;
    },
    async create(identity, token, signal) {
      const response = await api('/sandboxes', 'POST', {
        image: { uri: options.image }, timeout, entrypoint: command,
        resourceLimits: { cpu: options.resources?.cpu ?? '2000m', memory: options.resources?.memory ?? '4Gi' },
        env: { ANYSWARM_ENV_TOKEN: token, ANYSWARM_ENV_PORT: String(port) },
        metadata: { 'anyswarm.environment': identity },
        networkPolicy: options.networkPolicy ?? { defaultAction: 'deny', egress: [{ action: 'deny', target: '0.0.0.0/0' }] },
      }, signal);
      requireValue(response.ok, 'UNAVAILABLE');
      const value = await response.json() as Sandbox;
      requireValue(typeof value.id === 'string' && !!value.id, 'CONFLICT');
      try { return await resource(value.id); }
      catch { return { id: value.id, url: root + '/sandboxes/' + encodeURIComponent(value.id) + '/proxy/' + port }; }
    },
    async find(identity) {
      const found: RemoteResource[] = [];
      for (let page = 1; ; page++) {
        const response = await api('/sandboxes?page=' + page + '&pageSize=100&metadata=' + encodeURIComponent('anyswarm.environment=' + identity));
        requireValue(response.ok, 'UNAVAILABLE');
        const value = await response.json() as { items: Sandbox[]; pagination: { page: number; totalPages: number } };
        requireValue(Array.isArray(value.items) && value.pagination?.page === page, 'CONFLICT');
        for (const sandbox of value.items) if (sandbox.metadata?.['anyswarm.environment'] === identity) {
          try { found.push(await resource(sandbox.id)); }
          catch { found.push({ id: sandbox.id, url: root + '/sandboxes/' + encodeURIComponent(sandbox.id) + '/proxy/' + port }); }
        }
        if (page >= value.pagination.totalPages || value.items.length < 100) return found;
        requireValue(page < 100, 'FULL');
      }
    },
    async verify(target, identity) {
      const value = await info(target.id);
      if (!value) return 'missing';
      if (value.metadata?.['anyswarm.environment'] !== identity) return 'unknown';
      return value.status?.state === 'Running' ? 'live' : 'owned';
    },
    async remove(target, identity) {
      const value = await info(target.id);
      if (!value) return 'released';
      if (value.metadata?.['anyswarm.environment'] !== identity) return 'unknown';
      const response = await api('/sandboxes/' + encodeURIComponent(target.id), 'DELETE');
      if (!response.ok && response.status !== 404) return 'unknown';
      const deadline = Date.now() + (options.stopMs ?? 5000);
      for (;;) {
        if (!await info(target.id)) return 'released';
        if (Date.now() >= deadline) return 'unknown';
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    },
  });
}
