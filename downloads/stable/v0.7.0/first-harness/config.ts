import { ProjectPreflightError, resolveSandboxConnection, workerImageFor, type ExecutorSelection, type ModelConfig,
  type RuntimeConnectionOptions, type SandboxConfig } from '@anyswarm/core';

export interface FirstHarnessConfiguration {
  sandbox: SandboxConfig;
  connection: RuntimeConnectionOptions;
  executor: ExecutorSelection;
  image: string;
  model: string;
  models: Record<string, ModelConfig>;
  /** Used by foreground clients. Explicit question clients ask for their own channel. */
  channel?: string;
}

export function firstHarnessConfig(): FirstHarnessConfiguration {
  const env = process.env;
  const { image, advertiseHost, publicUrl, executor: setupExecutor, endpointSource: _source, ...sandbox } = resolveSandboxConnection();
  const executor = env.ANYSWARM_EXECUTOR ?? setupExecutor ?? 'pi';
  if (executor !== 'pi' && executor !== 'codex') throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Set ANYSWARM_EXECUTOR to pi or codex, or provide an executor in your TypeScript configuration.');
  const protocol = env.ANYSWARM_MODEL_PROTOCOL ?? 'responses';
  if (protocol !== 'responses' && protocol !== 'chat-completions') {
    throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Set ANYSWARM_MODEL_PROTOCOL to responses or chat-completions.');
  }
  if (executor === 'codex' && protocol !== 'responses') throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Codex requires ANYSWARM_MODEL_PROTOCOL=responses.');
  if (executor === 'codex' && !env.ANYSWARM_MODEL_ID?.trim()) throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Set ANYSWARM_MODEL_ID to a model supported by your Codex Responses endpoint.');
  const contextWindow = env.ANYSWARM_CONTEXT_WINDOW === undefined ? undefined : Number(env.ANYSWARM_CONTEXT_WINDOW);
  if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 2048)) {
    throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'ANYSWARM_CONTEXT_WINDOW must be the configured model context limit, at least 2048 tokens.');
  }
  const model: ModelConfig = {
    provider: env.ANYSWARM_MODEL_PROVIDER ?? 'openai',
    model: env.ANYSWARM_MODEL_ID ?? 'gpt-5-mini',
    upstream: { url: env.ANYSWARM_MODEL_URL ?? '', headers: env.ANYSWARM_MODEL_TOKEN ? { authorization: `Bearer ${env.ANYSWARM_MODEL_TOKEN}` } : {} },
    ...(protocol === 'chat-completions' ? { protocol } : {}),
    ...(contextWindow ? { capabilities: { contextWindow, maxOutputTokens: 1024, tools: true, reasoning: false } } : {}),
  };
  return {
    sandbox, executor, image: image ?? workerImageFor(executor),
    connection: { advertiseHost, publicUrl,
      modelGateway: { requestTimeoutMs: 90_000, maxOutputTokens: executor === 'codex' ? null : 1024, maxRequests: 32 } },
    channel: env.ANYSWARM_FIRST_CHANNEL ?? 'preview', model: 'default', models: { default: model },
  };
}

export default firstHarnessConfig();
