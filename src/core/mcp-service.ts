import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { Client, StreamableHTTPClientTransport, isInputRequiredResult, type Tool, type Transport } from '@modelcontextprotocol/client';
import { StdioClientTransport, type StdioServerParameters } from '@modelcontextprotocol/client/stdio';
import { AnySwarmError } from '../errors.js';
import { createServiceReplyAdapter, isJson, SERVICE_IDENTIFIER, ServiceTransportError, setAdapterPrivateValues } from './services.js';
import type { ServiceDefinition, ServiceInterface, ServiceOperation, ServiceReply } from './service-types.js';
import type { ServiceLifecycleContext } from './service-lifecycle-types.js';
import { matchProcessIdentity, processIdentity, stopManagedProcess } from './service-process.js';

export interface McpHttpServiceOptions {
  url: string;
  token?: string;
}

export interface McpStdioServiceOptions {
  command: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  cwd?: string;
}

export type McpServiceOptions = McpHttpServiceOptions | McpStdioServiceOptions;

const MCP_INTERFACE_DESCRIPTION = 'Tools advertised by the connected MCP server';
const DRAFT_2020 = 'https://json-schema.org/draft/2020-12/schema';
const MAX_TOOLS = 512;
const MAX_RESULT_BYTES = 2 * 1024 * 1024;

function importTools(tools: readonly Tool[]) {
  if (tools.length > MAX_TOOLS) throw new AnySwarmError('INVALID_CONTRACT', 'MCP server advertised too many tools');
  const names = new Map<string, Tool>();
  const operations: Record<string, ServiceOperation> = Object.create(null);
  for (const tool of tools) {
    const id = tool.name.toLowerCase().replaceAll(/[^a-z0-9_-]/g, '_').replace(/^([^a-z])/, 'tool_$1');
    if (!SERVICE_IDENTIFIER.test(id) || names.has(id)) {
      throw new AnySwarmError('INVALID_CONTRACT', 'MCP tool names collide or cannot be represented as Service operations');
    }
    names.set(id, tool);
    operations[id] = {
      description: tool.description?.trim().slice(0, 4000) || `Call MCP tool ${tool.name}`,
      inputSchema: { $schema: DRAFT_2020, ...tool.inputSchema },
      ...(tool.outputSchema ? { outputSchema: { $schema: DRAFT_2020, ...tool.outputSchema } } : {}),
    };
  }
  return { names, definition: { description: MCP_INTERFACE_DESCRIPTION, operations } satisfies ServiceInterface };
}

class ManagedMcpTransport extends StdioClientTransport {
  private readonly context: ServiceLifecycleContext;

  constructor(parameters: StdioServerParameters, context: ServiceLifecycleContext) {
    super(parameters);
    this.context = context;
  }

  override async start() {
    await super.start();
    const identity = this.pid && await processIdentity(this.pid);
    if (!identity) throw new AnySwarmError('SERVICE_UNAVAILABLE', 'MCP process exited before its ownership could be recorded');
    this.context.recordResource(identity);
  }
}

function mcpEndpoint(options: McpServiceOptions) {
  if ('url' in options) {
    const { token } = options;
    let url: URL;
    try { url = new URL(options.url); }
    catch { throw new AnySwarmError('INVALID_CONTRACT', 'MCP Service requires a valid URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search ||
        (token !== undefined && (typeof token !== 'string' || !token.trim()))) {
      throw new AnySwarmError('INVALID_CONTRACT', 'MCP Service requires a credential-free HTTP(S) URL and an optional Host bearer token');
    }
    const endpoint = { transport: 'http-json' as const, url: url.href };
    const implementationId = 'mcp-http-' + createHash('sha256').update(JSON.stringify([url.href, token ?? null])).digest('hex');
    return { endpoint, implementationId, ownership: 'attached' as const, secrets: token ? [token] : [],
      transport: (): Transport => new StreamableHTTPClientTransport(url, { requestInit: {
        redirect: 'error', ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      } }),
    };
  }
  if (!['linux', 'darwin'].includes(process.platform) || !isAbsolute(options.command) ||
      (options.args !== undefined && (!Array.isArray(options.args) || options.args.some(argument => typeof argument !== 'string'))) ||
      (options.cwd !== undefined && !isAbsolute(options.cwd)) ||
      (options.env !== undefined && Object.values(options.env).some(value => typeof value !== 'string'))) {
    throw new AnySwarmError('INVALID_CONTRACT', 'Managed MCP stdio requires Linux or macOS, an absolute executable and typed argv/environment');
  }
  const parameters = { command: options.command, args: [...options.args ?? []], cwd: options.cwd,
    env: Object.fromEntries(Object.entries(options.env ?? {}).sort(([a], [b]) => a.localeCompare(b))) };
  const implementationId = 'mcp-stdio-' + createHash('sha256').update(JSON.stringify(parameters)).digest('hex');
  return { endpoint: { transport: 'in-process' as const }, implementationId, ownership: 'managed' as const,
    secrets: Object.values(parameters.env), transport: (context: ServiceLifecycleContext): Transport => new ManagedMcpTransport({
      ...parameters, stderr: 'ignore', maxBufferSize: MAX_RESULT_BYTES,
    }, context),
  };
}

function mcpProcessIdentity({ resource }: ServiceLifecycleContext) {
  if (resource === undefined) return undefined;
  if (!resource || typeof resource !== 'object' || Array.isArray(resource) ||
      typeof resource.pid !== 'number' || !Number.isSafeInteger(resource.pid) || resource.pid <= 0 ||
      typeof resource.startTime !== 'string' || typeof resource.bootId !== 'string') {
    throw new AnySwarmError('OPERATION_UNKNOWN', 'MCP process identity could not be verified');
  }
  return { pid: resource.pid, startTime: resource.startTime, bootId: resource.bootId };
}

export function mcpService(options: McpServiceOptions): ServiceDefinition {
  const { endpoint, implementationId, ownership, secrets, transport } = mcpEndpoint(options);
  return {
    provider: 'mcp', endpoint, discoversOperations: true,
    create() {
      let client: Client | undefined;
      let directory = importTools([]);
      let publish: ((next: ServiceInterface) => void) | undefined;
      const clearDirectory = () => {
        directory = importTools([]);
        publish?.(directory.definition);
      };
      const accept = (tools: readonly Tool[]) => {
        const next = importTools(tools);
        publish?.(next.definition);
        directory = next;
        return next.definition;
      };
      async function connect(context: ServiceLifecycleContext) {
        const prior = ownership === 'managed' ? mcpProcessIdentity(context) : undefined;
        if (prior && await matchProcessIdentity(prior)) {
          throw new AnySwarmError('OPERATION_UNKNOWN', 'The previous MCP subprocess still holds its connection identity');
        }
        const connection = new Client({ name: 'AnySwarm', version: '1' }, {
          versionNegotiation: { mode: 'auto', probe: { timeoutMs: 3000 } }, inputRequired: { autoFulfill: false },
          listChanged: { tools: { onChanged(error, tools) {
            if (connection !== client) return;
            if (error || !tools) { clearDirectory(); return; }
            try { accept(tools); } catch { clearDirectory(); }
          } } },
        });
        client = connection;
        try {
          await connection.connect(transport(context), { signal: context.signal });
          if (ownership === 'attached') context.recordResource({ connection: implementationId });
        } catch {
          throw new AnySwarmError('SERVICE_UNAVAILABLE', 'MCP connection could not be established');
        }
      }

      const adapter = createServiceReplyAdapter(async request => {
        const tool = directory.names.get(request.capability.operation);
        if (!client || !tool) throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'MCP operation is unavailable');
        request.assertAuthorized();
        const { outputSchema, ...transportTool } = tool;
        let outcome;
        try {
          outcome = await client.callTool({
            name: tool.name, arguments: request.input as Record<string, unknown>,
            _meta: { 'anyswarm.github.io/caller': request.caller },
          }, {
            signal: request.signal, timeout: request.capability.timeout_ms ?? 86_400_000,
            allowInputRequired: true,
            // The Bridge validates output once. An explicit definition disables SDK re-dispatch.
            toolDefinition: transportTool,
          });
        } catch {
          throw new ServiceTransportError('SERVICE_UNAVAILABLE', 'MCP tool request did not return a usable protocol response');
        }
        if (isInputRequiredResult(outcome)) {
          return { ok: false, error: { code: 'MCP_INTERACTION_UNSUPPORTED', message: 'This MCP Service requires an interactive protocol step' } };
        }
        if (!isJson(outcome) || Buffer.byteLength(JSON.stringify(outcome)) > MAX_RESULT_BYTES) {
          throw new ServiceTransportError('SERVICE_OUTPUT_INVALID', 'MCP tool reply could not be represented within the Service result limit');
        }
        const content = outcome.content as NonNullable<ServiceReply['content']>;
        if (outcome.isError) {
          const text = outcome.content.find(block => block.type === 'text');
          return { ok: false, error: { code: 'MCP_TOOL_ERROR', message: text?.text.trim().slice(0, 1000) || 'MCP tool returned an error',
            ...(isJson(outcome.structuredContent) ? { details: outcome.structuredContent } : {}) }, content };
        }
        if (outputSchema && outcome.structuredContent === undefined) {
          throw new ServiceTransportError('SERVICE_OUTPUT_INVALID', 'MCP tool omitted required structured output');
        }
        return { ok: true, result: isJson(outcome.structuredContent) ? outcome.structuredContent : null, content };
      });
      if (secrets.length) setAdapterPrivateValues(adapter, secrets);
      return { adapter, lifecycle: {
        ownership, implementationId,
        prepare: connect,
        async restore(context) {
          if (ownership === 'managed') {
            const prior = mcpProcessIdentity(context);
            if (!prior) return context.state === 'starting' ? 'blocked' : 'stopped';
            return await matchProcessIdentity(prior) ? 'disconnected' : 'stopped';
          }
          await connect(context);
          return 'ready';
        },
        async health({ signal }) {
          if (!client) return { status: 'disconnected' };
          await client.ping({ signal });
          return { status: 'ready' };
        },
        async discover({ signal }) {
          if (!client) throw new AnySwarmError('SERVICE_UNAVAILABLE', 'MCP Service is disconnected');
          let tools;
          try { ({ tools } = await client.listTools(undefined, { signal, cacheMode: 'refresh' })); }
          catch { throw new AnySwarmError('SERVICE_UNAVAILABLE', 'MCP tool discovery failed'); }
          return accept(tools);
        },
        watchDirectory(listener) {
          publish = listener;
          return () => { publish = undefined; };
        },
        async stop(context) {
          const connection = client;
          client = undefined;
          publish = undefined;
          clearDirectory();
          await connection?.close();
          const prior = ownership === 'managed' ? mcpProcessIdentity(context) : undefined;
          if (prior) await stopManagedProcess(prior, context.signal);
        },
      } };
    },
  };
}
