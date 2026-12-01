import { fileURLToPath } from 'node:url';
import { httpService, managedProcessLifecycle, mcpService, type ServiceDefinition } from '@anyswarm/anyswarm';

export function findingsMcpService() {
  return mcpService({ command: process.execPath, args: [fileURLToPath(new URL('./mcp-server.js', import.meta.url))] });
}

export async function readProcess(url: string, signal = AbortSignal.timeout(3000)) {
  const response = await fetch(url + '/state', { signal });
  if (!response.ok) throw new Error(`Process health returned HTTP ${response.status}`);
  return await response.json() as { message: string; pid: number };
}

export function findingsProcessService(url: string, storagePath?: string): ServiceDefinition {
  const definition = httpService({
    description: 'Read a finding committed by an independent HTTP process',
    operations: {
      read: { description: 'Read the committed finding and current process ID', sideEffect: 'read', idempotent: true,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    },
  }, { url, recoveryIdentity: { implementation: 'process-findings-v1' }, operations: { read: () => ({ method: 'GET', path: '/state' }) } });
  if (!storagePath) return definition;
  return { ...definition, create() {
    const instance = definition.create();
    return { ...instance, lifecycle: managedProcessLifecycle({
      implementationId: 'process-findings-v1', command: process.execPath,
      args: [fileURLToPath(new URL('./process-server.js', import.meta.url)), storagePath, new URL(url).port],
      storage: { id: 'process-findings', path: storagePath, format: 'json-v1' },
      async ready({ signal }) {
        const deadline = Date.now() + 5000;
        while (!signal.aborted && Date.now() < deadline) {
          try { return (await readProcess(url, signal)).message === 'A committed process finding'; }
          catch { await new Promise(resolve => setTimeout(resolve, 25)); }
        }
        return false;
      },
      async health({ signal }) { return await readProcess(url, signal); },
    }) };
  } };
}
