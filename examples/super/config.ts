import { createSandbox, resolveSandboxConnection, workerImageFor, type CreateRuntimeOptions } from '@anyswarm/core';

export interface PersonalSettings {
  repository: string;
  account: string;
  users: string[];
  paths: string[];
  publish: boolean;
  pollMs: number;
  since: string;
}

export const defaults = { pollMs: 15_000, maxWork: 2, maxTurns: 8, fileBytes: 128 * 1024 };

export function runtimeOptions(outputDir: string) {
  const { image, executor: configured, advertiseHost, publicUrl, endpointSource: _source, ...sandbox } =
    resolveSandboxConnection({}, 'SUPER');
  const executor = process.env.ANYSWARM_EXECUTOR ?? configured ?? 'pi';
  if (executor !== 'pi') throw new Error('Choose Pi with anys setup; Personal requires scoped local tools per role.');
  const url = process.env.ANYSWARM_MODEL_URL;
  const model = process.env.ANYSWARM_MODEL_ID;
  if (!url || !model) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID using your existing backend settings.');
  const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai';
  const reasoning = process.env.ANYSWARM_MODEL_REASONING;
  if (reasoning !== undefined && reasoning !== 'true' && reasoning !== 'false') {
    throw new Error('ANYSWARM_MODEL_REASONING must be true or false.');
  }
  const capabilities = reasoning === undefined ? undefined : {
    contextWindow: 64_000, maxOutputTokens: 3072, tools: true, reasoning: reasoning === 'true',
  };
  const token = process.env.ANYSWARM_MODEL_TOKEN;
  const extra: unknown = process.env.ANYSWARM_MODEL_HEADERS_JSON ? JSON.parse(process.env.ANYSWARM_MODEL_HEADERS_JSON) : {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) ||
      Object.values(extra).some(value => typeof value !== 'string')) throw new Error('Model headers must be a JSON object of strings.');
  const headers: Record<string, string> = { ...extra, ...(token && { authorization: `Bearer ${token}` }) };
  const bindPort = process.env.ANYSWARM_SUPER_CALLBACK_PORT === undefined ? undefined : Number(process.env.ANYSWARM_SUPER_CALLBACK_PORT);
  const host = process.env.ANYSWARM_ADVERTISE_HOST ?? advertiseHost;
  if (bindPort !== undefined && (!host || publicUrl || !Number.isInteger(bindPort) || bindPort < 1024 || bindPort > 65535)) {
    throw new Error('Durable cleanup requires a fixed callback port and a Worker-reachable ANYSWARM_ADVERTISE_HOST.');
  }
  return {
    options: {
      executor, sandbox: createSandbox(sandbox), outputDir,
      connection: {
        advertiseHost: host,
        publicUrl: bindPort ? `http://${host}:${bindPort}` : publicUrl,
        ...(bindPort && { bindPort, bindHost: host }),
        modelGateway: { requestTimeoutMs: 90_000, maxOutputTokens: 3072, maxRequests: 80 },
      },
      models: { default: { provider, model, capabilities,
        upstream: { url, headers } } },
      ...(bindPort && { persistence: { deploymentId: 'personal-super-v1', contract: 'personal-super-v1' } }),
    } satisfies Omit<CreateRuntimeOptions, 'profiles' | 'maxAgents' | 'services'>,
    image: image ?? workerImageFor(executor),
  };
}
export default defaults;
