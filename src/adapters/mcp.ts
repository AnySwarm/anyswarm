import { defineMedium, type MediumDescriptor } from '../build/medium.js';
import { compileInput } from '../build/schema.js';
import { failure } from '../contracts/commands.js';
import type { AttachedMedium } from '../contracts/ports.js';
import type { Json, Status } from '../contracts/sdk.js';
import type { SessionTool } from '../sessions/tools.js';

export interface MCPOptions {
  name?: string;
  roles?: Readonly<Record<string, readonly string[]>>;
  /** Operator-only tool accepting {operationId}. A service must persist the supplied identity before committing. */
  status?: string;
  timeoutMs?: number;
  headers?: Readonly<Record<string, string>>;
}
export interface MCPDescriptor extends MediumDescriptor {
  readonly attached: string;
  connect(): AttachedMedium;
}
const clientPath = '@modelcontextprotocol/sdk/client/';
async function open(url: URL, headers: Record<string, string>, timeout: number, signal?: AbortSignal) {
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import(clientPath + 'index.js') as Promise<typeof import('@modelcontextprotocol/sdk/client/index.js')>,
    import(clientPath + 'streamableHttp.js') as Promise<
      typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js')
    >,
  ]);
  const client = new Client({ name: 'anyswarm', version: '1' });
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } });
  async function close() {
    try {
      if (transport.sessionId) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            transport.terminateSession(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(failure('UNKNOWN')), timeout);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      await client.close();
    }
  }
  try {
    await client.connect(transport, {
      timeout,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
    return { client, close };
  } catch {
    await client.close().catch(() => {});
    throw failure('UNAVAILABLE');
  }
}

/** Discover only named operations through the deployment's optional MCP SDK installation. */
export async function mcp(
  address: string,
  allow: Readonly<Record<string, 'read' | 'write'>>,
  options: MCPOptions = {},
): Promise<MCPDescriptor> {
  const url = URL.parse(address);
  const { name = 'judge', status, timeoutMs: timeout = 10000 } = options;
  const headers = { ...options.headers };
  const selected = new Map(Object.entries(allow));
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !selected.size ||
    selected.size > 128 ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 120000 ||
    [...selected.values()].some((v) => v !== 'read' && v !== 'write') ||
    (status !== undefined && (!status || selected.has(status)))
  )
    throw failure('INVALID');
  const start = (signal?: AbortSignal) => open(url, headers, timeout, signal);
  const discovery = await start();
  const tools: SessionTool[] = [];
  const checks = new Map<string, (args: Json) => void>();
  const seen = new Set<string>();
  const cursors = new Set<string>();
  try {
    let cursor: string | undefined;
    const signal = AbortSignal.timeout(timeout);
    do {
      const page = await discovery.client.listTools(cursor ? { cursor } : undefined, { timeout, signal });
      for (const t of page.tools) {
        if (seen.has(t.name)) throw failure('CONFLICT');
        seen.add(t.name);
        if (!selected.has(t.name) && t.name !== status) continue;
        const schema = t.inputSchema as Json;
        const validate = compileInput(schema);
        if (t.name === status) {
          validate({ operationId: 'probe' });
          continue;
        }
        checks.set(t.name, validate);
        tools.push({
          name: name + '_' + t.name,
          description: t.description || t.name,
          inputSchema: schema,
          target: { medium: name, op: t.name, topic: 'tools' },
        });
      }
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (!cursor || cursors.has(cursor) || cursors.size >= 64) throw failure('INVALID');
        cursors.add(cursor);
      }
    } while (cursor);
    if (checks.size !== selected.size || (status && !seen.has(status))) throw failure('UNSUPPORTED');
  } finally {
    await discovery.close();
  }
  const manifest = Object.fromEntries([...selected].map(([op, effect]) => [op, { topic: 'tools', effect }]));
  async function call(
    session: Awaited<ReturnType<typeof start>>,
    op: string,
    input: Json,
    id: string,
    signal?: AbortSignal,
  ) {
    const result = await session.client.callTool(
      { name: op, arguments: input as Record<string, unknown>, _meta: { 'anyswarm/operationId': id } },
      undefined,
      { timeout, signal },
    );
    if (result.isError) throw failure('UNAVAILABLE');
    if (result.structuredContent !== undefined) return result.structuredContent as Json;
    const rows = result.content;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.type !== 'text') throw failure('INVALID');
    return JSON.parse(rows[0].text) as Json;
  }
  function connect(): AttachedMedium {
    let connection: ReturnType<typeof start> | undefined;
    let closed = false;
    return {
      manifest,
      capabilities: [],
      queryAfterReply: !!status,
      validate(action) {
        const validate = checks.get(action.op);
        if (!validate) throw failure('DENIED');
        validate(action.input);
        return undefined;
      },
      async invoke(action) {
        if (closed || !checks.has(action.op)) throw failure('DENIED');
        checks.get(action.op)!(action.input);
        const opening = (connection ??= start());
        let session: Awaited<typeof opening>;
        try {
          session = await opening;
        } catch (error) {
          if (connection === opening) connection = undefined;
          throw error;
        }
        action.signal.throwIfAborted();
        if (closed) throw failure('CLOSING');
        const value = await call(session, action.op, action.input, action.operationId, action.signal);
        return { value, effect: selected.get(action.op) === 'write' ? 'unverified' : 'none' };
      },
      ...(status && {
        async resolve(operationId: string, signal?: AbortSignal) {
          signal?.throwIfAborted();
          const session = await start(signal);
          try {
            signal?.throwIfAborted();
            return (await call(session, status, { operationId }, operationId, signal)) as unknown as Status;
          } finally {
            await session.close();
          }
        },
      }),
      async disconnect() {
        closed = true;
        const session = await connection?.catch(() => undefined);
        await session?.close();
      },
    };
  }
  return defineMedium({ name, attached: name, tools, roles: options.roles, connect }) as MCPDescriptor;
}
