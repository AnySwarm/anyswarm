import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Json } from '../contracts/sdk.js';
import type { NativeInput } from '../contracts/session.js';
import { digest, JsonLines, object, text, type Emit, type Invoke } from './common.js';

export async function mcpBroker(input: NativeInput, invoke: Invoke, emit: Emit) {
  const directory = mkdtempSync(join(tmpdir(), 'anyswarm-native-mcp-'));
  chmodSync(directory, 0o700);
  const path = join(directory, 'port');
  const token = randomBytes(32).toString('hex');
  const sockets = new Set<Socket>();
  let active = true;
  let tail = Promise.resolve();
  const server = createServer(socket => {
    sockets.add(socket);
    const lines = new JsonLines(socket);
    const connection = randomUUID();
    const completed = new Map<string, { hash: string; result: Promise<unknown> }>();
    const reply = (id: unknown, result: unknown) => socket.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    void (async () => {
      try {
        for (;;) {
          const packet = await lines.next();
          if (packet.token !== token || !active) throw Error('DENIED');
          const frame = object(packet.frame);
          if (frame.id === undefined) continue;
          const key = JSON.stringify(frame.id);
          const hash = digest([frame.method, frame.params]);
          const old = completed.get(key);
          if (old && old.hash !== hash) throw Error('CONFLICT');
          const run = async () => {
            if (frame.method === 'initialize') return {
              protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'anyswarm-native-port', version: '1' },
            };
            if (frame.method === 'ping') return {};
            if (frame.method === 'tools/list') return { tools: input.tools };
            if (frame.method !== 'tools/call') throw Error('DENIED');
            const params = object(frame.params);
            const name = text(params.name);
            if (!input.tools.some(tool => tool.name === name)) return {
              isError: true, content: [{ type: 'text', text: '{"code":"DENIED"}' }],
            };
            const before = tail;
            const done = Promise.withResolvers<void>();
            tail = done.promise;
            await before;
            try {
              if (!active) throw Error('CLOSING');
              const id = digest([input.activation, connection, key]);
              emit({ type: 'event', name: 'native.tool', data: { nativeId: key, name } });
              const result = await invoke(id, name, (params.arguments ?? {}) as Json);
              return { isError: !result.ok, content: [{ type: 'text',
                text: JSON.stringify(result.ok ? result.value : { code: result.code }) }] };
            } finally { done.resolve(); }
          };
          const result = old?.result ?? run();
          completed.set(key, { hash, result });
          try { reply(frame.id, await result); }
          catch { socket.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id,
            error: { code: -32601, message: 'Unavailable operation' } }) + '\n'); }
        }
      } catch { socket.destroy(); }
      finally { sockets.delete(socket); lines.close(); }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve());
  });
  chmodSync(path, 0o600);
  return {
    declaration: {
      name: 'anyswarm', command: process.execPath,
      args: [fileURLToPath(new URL('./mcp.js', import.meta.url))],
      env: [{ name: 'ANYSWARM_NATIVE_SOCKET', value: path }, { name: 'ANYSWARM_NATIVE_TOKEN', value: token }],
    },
    async close() {
      active = false;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
