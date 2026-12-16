import { ProjectPreflightError, resolveSandboxConnection, workerImageFor,
  type CreateRuntimeOptions, type SandboxConfig } from '@anyswarm/core';

export interface ParallelSwarmConfig extends Pick<CreateRuntimeOptions, 'executor' | 'connection' | 'models' | 'filePolicy'> {
  sandbox: SandboxConfig;
  image: string;
  model?: string;
  turnTimeoutMs?: number;
  closeTimeoutMs?: number;
}

function invalid(message: string): never {
  throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', message);
}

export function parallelSwarmConfig(): ParallelSwarmConfig {
  const env = process.env;
  const setting = (key: string) => env[`ANYSWARM_${key}`] ?? env[`ANYSWARM_PARALLEL_SWARM_${key}`];
  const { image, advertiseHost, publicUrl, endpointSource: _source, executor: setupExecutor, ...sandbox } =
    resolveSandboxConnection({}, 'PARALLEL_SWARM');
  const executor = setting('EXECUTOR') ?? setupExecutor ?? 'pi';
  if (executor !== 'pi' && executor !== 'codex') invalid('Select pi or codex with ANYSWARM_EXECUTOR.');
  const url = setting('MODEL_URL');
  if (!url) invalid('Set ANYSWARM_MODEL_URL to your model endpoint before running Parallel Swarm.');
  const protocol = setting('MODEL_PROTOCOL') ?? 'responses';
  if (protocol !== 'responses' && protocol !== 'chat-completions') invalid('Select responses or chat-completions with ANYSWARM_MODEL_PROTOCOL.');
  if (executor === 'codex' && protocol !== 'responses') invalid('The Codex executor requires a Responses model endpoint.');
  const model = setting('MODEL_ID') ?? (executor === 'pi' ? 'gpt-5-mini' : undefined);
  if (!model) invalid('Set ANYSWARM_MODEL_ID to a model supported by the selected Codex executor.');
  const token = setting('MODEL_TOKEN');
  const contextWindow = setting('CONTEXT_WINDOW') === undefined ? undefined : Number(setting('CONTEXT_WINDOW'));
  if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 2048)) {
    invalid('ANYSWARM_CONTEXT_WINDOW must be the model context limit, at least 2048 tokens.');
  }
  return {
    sandbox, executor, image: image ?? workerImageFor(executor), model: 'default',
    turnTimeoutMs: 120_000, closeTimeoutMs: 60_000,
    connection: { advertiseHost, publicUrl, modelGateway: { maxOutputTokens: executor === 'codex' ? null : 2048 } },
    models: { default: {
      provider: setting('MODEL_PROVIDER') ?? 'openai', model, protocol,
      ...(contextWindow ? { capabilities: { contextWindow, maxOutputTokens: 2048, tools: true, reasoning: false } } : {}),
      upstream: { url, headers: token ? { authorization: `Bearer ${token}` } : {} },
    } },
  };
}

export default parallelSwarmConfig();
