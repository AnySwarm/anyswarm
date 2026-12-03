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

export type PersonalStartupFailure = {
  phase: 'github-identity' | 'backend-configuration' | 'runtime-initialization' | 'processing';
  code: string;
  hint: string;
  launchId?: string;
};

export const defaults = { pollMs: 15_000, maxWork: 2, maxTurns: 8, fileBytes: 128 * 1024 };

export class PersonalConfigurationError extends Error {
  constructor(readonly code: string, hint: string) { super(hint); }
}

export function backendDiagnostic(error: unknown) {
  if (error instanceof PersonalConfigurationError) return { code: error.code, hint: error.message };
  return { code: 'PERSONAL_BACKEND_CONFIG_INVALID', hint: 'Review the Pi and OpenSandbox configuration with anyswarm doctor. Select Pi with anyswarm setup --backend pi.' };
}

export function runtimeOptions(outputDir: string) {
  if (process.env.ANYSWARM_EXECUTOR && process.env.ANYSWARM_EXECUTOR !== 'pi') {
    throw new PersonalConfigurationError('PERSONAL_PI_REQUIRED', 'Personal requires Pi. Run anyswarm setup --backend pi and select Pi in ANYSWARM_EXECUTOR.');
  }
  const { image, executor: configured, advertiseHost, publicUrl, endpointSource: _source, ...sandbox } =
    resolveSandboxConnection({}, 'SUPER');
  const executor = process.env.ANYSWARM_EXECUTOR ?? configured ?? 'pi';
  if (executor !== 'pi') throw new PersonalConfigurationError('PERSONAL_PI_REQUIRED', 'Personal requires Pi. Run anyswarm setup --backend pi.');
  const url = process.env.ANYSWARM_MODEL_URL;
  const model = process.env.ANYSWARM_MODEL_ID;
  if (!url || !model) throw new PersonalConfigurationError('PERSONAL_MODEL_CONFIG_MISSING',
    'Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID using your existing backend settings.');
  const endpoint = URL.parse(url);
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol)) {
    throw new PersonalConfigurationError('PERSONAL_MODEL_URL_INVALID', 'Set ANYSWARM_MODEL_URL to the full HTTP or HTTPS Responses endpoint.');
  }
  const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai';
  const reasoning = process.env.ANYSWARM_MODEL_REASONING;
  if (reasoning !== undefined && reasoning !== 'true' && reasoning !== 'false') {
    throw new PersonalConfigurationError('PERSONAL_MODEL_REASONING_INVALID', 'ANYSWARM_MODEL_REASONING must be true or false.');
  }
  const capabilities = reasoning === undefined ? undefined : {
    contextWindow: 64_000, maxOutputTokens: 3072, tools: true, reasoning: reasoning === 'true',
  };
  const token = process.env.ANYSWARM_MODEL_TOKEN;
  let extra: unknown = {};
  try { if (process.env.ANYSWARM_MODEL_HEADERS_JSON) extra = JSON.parse(process.env.ANYSWARM_MODEL_HEADERS_JSON); }
  catch { extra = null; }
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) ||
      Object.values(extra).some(value => typeof value !== 'string')) {
    throw new PersonalConfigurationError('PERSONAL_MODEL_HEADERS_INVALID', 'ANYSWARM_MODEL_HEADERS_JSON must be a JSON object of strings.');
  }
  const headers: Record<string, string> = { ...extra, ...(token && { authorization: `Bearer ${token}` }) };
  const bindPort = process.env.ANYSWARM_SUPER_CALLBACK_PORT === undefined ? undefined : Number(process.env.ANYSWARM_SUPER_CALLBACK_PORT);
  const host = process.env.ANYSWARM_ADVERTISE_HOST ?? advertiseHost;
  if (bindPort !== undefined && (!host || publicUrl || !Number.isInteger(bindPort) || bindPort < 1024 || bindPort > 65535)) {
    throw new PersonalConfigurationError('PERSONAL_CALLBACK_CONFIG_INVALID',
      'Durable cleanup requires a fixed callback port and a Worker-reachable ANYSWARM_ADVERTISE_HOST.');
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

export function inspectBackendConfiguration(outputDir: string) {
  try {
    runtimeOptions(outputDir);
    return { configuration: 'valid', executor: 'pi', connectivity: 'unverified' } as const;
  } catch (error) {
    return { configuration: 'invalid', connectivity: 'unverified', ...backendDiagnostic(error) } as const;
  }
}
export default defaults;
