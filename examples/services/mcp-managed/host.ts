import { resolve } from 'node:path';
import { createSandbox, resolveSandboxConnection, ServiceRegistry, workerImageFor,
  type CreateRuntimeOptions } from '@anyswarm/anyswarm';
import { findingsMcpService, findingsProcessService } from './service.js';

export function hostOptions(directory: string, processUrl: string, withAgent = false): CreateRuntimeOptions {
  const connection = resolveSandboxConnection();
  // Runtime requires a Profile even in the host-only lifecycle checks. Those
  // checks never spawn an Agent or resolve/build a Worker.
  const image = withAgent ? connection.image ?? workerImageFor('pi') : 'unused-lifecycle-profile';
  const modelUrl = process.env.ANYSWARM_MODEL_URL;
  const modelId = process.env.ANYSWARM_MODEL_ID;
  if (withAgent && (!modelUrl || !modelId)) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID for the Agent run');
  const services = new ServiceRegistry();
  services.register('findings', findingsMcpService());
  services.register('process', findingsProcessService(processUrl, resolve(directory, 'finding.json')));
  return {
    sandbox: createSandbox({ lifecycleBaseUrl: connection.lifecycleBaseUrl, apiKey: connection.apiKey, endpointHost: connection.endpointHost }),
    executor: 'pi', services,
    profiles: { reader: {
      image, model: 'default', writable: false, tools: [],
      services: { findings: ['describe'], process: ['read'] },
    } },
    models: { default: { provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai', model: modelId ?? 'unused',
      upstream: { url: modelUrl ?? 'http://127.0.0.1:9/v1/responses',
        headers: process.env.ANYSWARM_MODEL_TOKEN ? { authorization: `Bearer ${process.env.ANYSWARM_MODEL_TOKEN}` } : {} } } },
    connection: { bindHost: '0.0.0.0', bindPort: Number(process.env.DEMO_CALLBACK_PORT ?? 8898),
      publicUrl: process.env.ANYSWARM_RUNTIME_PUBLIC_URL ?? `http://${connection.advertiseHost ?? '172.17.0.1'}:${process.env.DEMO_CALLBACK_PORT ?? 8898}`,
      modelGateway: { requestTimeoutMs: 60000 } },
    maxAgents: 1, outputDir: directory,
    persistence: { deploymentId: 'mcp-process-example', contract: 'mcp-process-v1' },
  };
}
