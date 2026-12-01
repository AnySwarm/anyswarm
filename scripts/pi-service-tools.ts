import { randomUUID, createHash } from 'node:crypto';

import type { ServiceToolMode as Mode } from '../src/core/service-types.js';
type Directory = { services: any[]; authorizationVersion?: number; directoryVersion?: string };
const emptyInput = { type: 'object', properties: {}, additionalProperties: false };

/** Every native and nested call crosses the authenticated Host Bridge independently. */
export async function createPiServiceTools(options: {
  url: string; token: string; mode?: Mode; localTools: readonly string[];
  emit(record: any): void;
}) {
  const endpoint = new URL(options.url.replace(/\/$/, '') + '/call');
  let directory: Directory;
  let pi: any;
  const registered = new Map<string, any>();
  const ownedNames = new Set<string>();
  async function call(body: any, signal?: AbortSignal) {
    const response = await fetch(endpoint, { method: 'POST', headers: {
      'content-type': 'application/json', authorization: `Bearer ${options.token}`,
    }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(30_000), redirect: 'error' });
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body!) {
      total += chunk.byteLength;
      if (total > 2 * 1024 * 1024) { await response.body?.cancel().catch(() => {}); throw new Error('Service Bridge response exceeds 2 MiB'); }
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  const mode = (service: any): Mode => options.mode ?? service.toolMode ?? 'direct';
  function definitions(current: Directory) {
    const result = new Map<string, any>();
    for (const service of current.services) {
      if (mode(service) === 'cli') {
        if (!options.localTools.includes('bash')) throw new Error('Service CLI mode requires Profile.tools to include bash');
        continue;
      }
      for (const operation of service.capabilities) {
        const rawName = `as__${service.id}__${operation.operation}`;
        const normalized = rawName.replace(/[^A-Za-z0-9_]/g, '_');
        const name = normalized.length <= 64 ? normalized : normalized.slice(0, 47) + '_' + createHash('sha256').update(rawName).digest('hex').slice(0, 16);
        if (result.has(name)) throw new Error('Service tool name collision');
        const definition = {
          name, label: `${service.id}.${operation.operation}`, description: operation.description,
          namespace: { name: service.id, description: service.purpose },
          parameters: operation.input_schema ?? emptyInput,
          outputSchema: serviceReplySchema(operation.output_schema),
          exposure: mode(service) === 'code' ? 'codemode' : 'direct',
          annotations: { readOnlyHint: operation.side_effect === 'read', idempotentHint: operation.idempotent === true },
          async execute(toolCallId: string, input: any, signal?: AbortSignal) {
            const operationId = randomUUID();
            let reply;
            try {
              reply = await call({ service_id: service.id, operation: operation.operation, payload: input,
                operation_id: operationId, parent_operation_id: toolCallId }, signal);
            } catch {
              reply = { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Bridge response was not received',
                details: { request_id: operationId, operation: operation.operation, request_outcome: 'unknown',
                  notice: `The outcome of request ${operationId} is unknown. Keep this ID and use any outcome check provided by the Service.` } } };
            }
            return { content: reply.content?.length ? reply.content : [{ type: 'text', text: JSON.stringify(reply) }],
              structuredContent: reply, isError: reply.ok !== true };
          },
        };
        result.set(name, definition);
      }
    }
    return result;
  }
  async function refresh() {
    const reply = await call({ operation: 'list_services', operation_id: randomUUID() });
    if (!reply.ok || !Array.isArray(reply.result?.services)) throw new Error('Service directory discovery failed');
    const next: Directory = reply.result;
    const definitionsForDirectory = definitions(next);
    if (pi) {
      for (const [name, definition] of registered) if (!definitionsForDirectory.has(name)) {
        pi.registerTool({ ...definition, exposure: 'hidden' });
      }
      for (const [name, definition] of definitionsForDirectory) {
        // The reserved namespace is never a source of local extension tools.
        const prior = pi.getAllTools().find((tool: any) => tool.name === name);
        if (prior && !ownedNames.has(name)) throw new Error('Service tool conflicts with a local extension');
        pi.registerTool(definition);
      }
      const code = next.services.some(service => mode(service) === 'code' && service.capabilities.length);
      pi.setActiveTools([...options.localTools, ...[...definitionsForDirectory.values()]
        .filter(definition => definition.exposure === 'direct').map(definition => definition.name), ...(code ? ['codemode', 'tool_search'] : [])]);
    }
    registered.clear();
    for (const [name, definition] of definitionsForDirectory) { registered.set(name, definition); ownedNames.add(name); }
    directory = next;
    options.emit({ type: 'core_service_directory', ...state(), status: 'applied' });
  }
  function state() {
    return { authorizationVersion: directory.authorizationVersion ?? null, appliedDirectoryVersion: directory.directoryVersion ?? null,
      services: directory.services.map(service => ({ id: service.id, mode: mode(service), operations: service.capabilities.map((operation: any) => operation.operation) })) };
  }
  await refresh();
  return {
    state,
    // Permit future dynamic Service names while the Host remains the per-call authority.
    allowedTools: [...options.localTools, 'as__*', 'codemode', 'tool_search'],
    extension(api: any) {
      pi = api;
      for (const definition of registered.values()) pi.registerTool(definition);
      pi.on('before_agent_start', async () => { await refresh(); });
    },
    async refresh() { await refresh(); },
  };
}

function serviceReplySchema(result: Record<string, unknown> = {}) {
  const meta = { type: 'object', properties: {
    operationId: { type: 'string' }, attemptId: { type: 'string' },
    requestOutcome: { enum: ['not_executed', 'returned', 'unknown'] },
    failureSource: { enum: ['service', 'bridge', 'transport'] },
  }, required: ['operationId', 'attemptId', 'requestOutcome'] };
  return { anyOf: [
    { type: 'object', properties: { ok: { const: true }, result, content: { type: 'array', items: {} }, meta }, required: ['ok', 'result'] },
    { type: 'object', properties: { ok: { const: false }, error: { type: 'object', properties: {
      code: { type: 'string' }, message: { type: 'string' }, details: {}, retryable: { type: 'boolean' },
    }, required: ['code', 'message'] }, content: { type: 'array', items: {} }, meta }, required: ['ok', 'error'] },
  ] };
}
