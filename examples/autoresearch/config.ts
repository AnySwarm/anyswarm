import { ProjectPreflightError, resolveSandboxConnection, workerImageFor, type AgentSessionConfig, type ExecutorSelection, type FilePolicy, type HarnessContext,
  type ModelConfig, type RuntimeConnectionOptions, type SandboxConfig, type SandboxProvider } from '@anyswarm/core';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Evaluator } from './research-service.js';

export interface ResearchBudget {
  workers: number;
  workMs: number;
  maxModelRequests?: number;
  maxEvaluations: number;
}

export interface ResearchRound {
  ready(signal: AbortSignal): Promise<number>;
  acquireJudge(kind: 'train' | 'final', signal: AbortSignal): Promise<() => void>;
}

export interface ResearchConfiguration {
  targetPath?: string;
  requiredFiles?: readonly string[];
  validateStarter?(initial: HarnessContext['initial']): Promise<void>;
  goal: string;
  direction: 'max' | 'min';
  targetScore?: number;
  budget: ResearchBudget;
  evaluator: Evaluator;
  executor: ExecutorSelection;
  image: string;
  model: ModelConfig;
  sandbox: SandboxConfig;
  sandboxProvider?: SandboxProvider;
  connection: RuntimeConnectionOptions;
  evaluationTimeoutMs?: number;
  closeTimeoutMs?: number;
  restrictNetwork?: boolean;
  continueAfterTrainBudget?: boolean;
  reviewDelivery?: 'turn-boundary';
  piThinkingLevel?: AgentSessionConfig['thinkingLevel'];
  filePolicy?: FilePolicy;
  maxPatchBytes?: number;
  round?: ResearchRound;
}

export const demoBudget: Readonly<ResearchBudget> = Object.freeze({
  workers: 4, workMs: 720_000, maxEvaluations: 8,
});
export const smallBudget: Readonly<ResearchBudget> = Object.freeze({
  workers: 2, workMs: 720_000, maxEvaluations: 4, maxModelRequests: 128,
});

export function frontierBudget(budget: ResearchBudget = demoBudget): ResearchBudget {
  return checkBudget(budget, 2);
}
export const demoGoal = 'Solve the official FrontierCS-2 binary_fuse_filter task described in README.md. The 8-bit and 16-bit population routines in include/binaryfusefilter.h are stubs. Implement both routines and send a complete first patch to public train promptly. If a local C compiler is unavailable, use train for compile and correctness feedback. Then explore memory, construction or lookup performance. Change only include/, coordinate directly and review peers’ patches against the official public train feedback.';
export const demoCloseTimeoutMs = 365_000;

export function frontierHome() {
  return resolve(process.env.ANYSWARM_AUTORESEARCH_STATE_DIR ??
    join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'anyswarm', 'autoresearch', 'frontiercs2'));
}

type ResearchConnection = Pick<ResearchConfiguration, 'executor' | 'image' | 'sandbox' | 'connection'>;

export function defaultResearchConnection(options: Partial<ResearchConnection> = {}) {
  const { sandbox, connection } = options;
  const saved = resolveSandboxConnection({
    ...sandbox, publicUrl: connection?.publicUrl, advertiseHost: connection?.advertiseHost, image: options.image,
  }, 'AUTORESEARCH', { includePreparedImage: true });
  const executor = options.executor ?? saved.executor ?? 'pi';
  const kind = typeof executor === 'string' ? executor : executor.kind;
  return {
    executor,
    image: saved.image ?? workerImageFor(executor),
    // Setup records the immutable image separately from the Runtime's local Worker selector.
    preparedWorker: saved.image === undefined && saved.executor === kind ? saved.preparedImage : undefined,
    sandbox: {
      ...sandbox, endpoint: undefined,
      lifecycleBaseUrl: saved.lifecycleBaseUrl, apiKey: saved.apiKey,
      useServerProxy: saved.useServerProxy, egressMode: saved.egressMode,
      resourceLimits: sandbox?.resourceLimits ?? { cpu: '2', memory: '4Gi' },
    },
    connection: { ...connection, publicUrl: saved.publicUrl, advertiseHost: saved.advertiseHost },
  } satisfies ResearchConnection & { preparedWorker?: string };
}

export function modelFromEnvironment(env = process.env): ModelConfig {
  const protocol = env.ANYSWARM_MODEL_PROTOCOL as ModelConfig['protocol'];
  const token = env.ANYSWARM_MODEL_TOKEN;
  return {
    provider: env.ANYSWARM_MODEL_PROVIDER ?? '',
    model: env.ANYSWARM_MODEL_ID ?? '',
    protocol,
    upstream: { url: env.ANYSWARM_MODEL_URL ?? '', headers: token ? { authorization: `Bearer ${token}` } : {} },
  };
}

export function modelConfigurationError(model: ModelConfig | undefined, executor?: ExecutorSelection) {
  if (!model?.provider?.trim() || !model.model?.trim() || !model.upstream?.url || !model.upstream.headers) {
    return 'Set model.provider, model.model and model.upstream in the shared configuration, or set ANYSWARM_MODEL_PROVIDER, ANYSWARM_MODEL_ID and ANYSWARM_MODEL_URL. Set ANYSWARM_MODEL_TOKEN if your endpoint requires a token.';
  }
  const url = URL.canParse(model.upstream.url) ? new URL(model.upstream.url) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return 'Use a full HTTP(S) request URL in model.upstream.url. Put credentials in protected headers instead of the URL.';
  }
  const protocol = typeof model.protocol === 'object' ? model.protocol.clientProtocol : model.protocol ?? 'responses';
  const backend = typeof executor === 'object' ? executor.kind : executor;
  if ((!protocol && typeof model.protocol !== 'object') || (backend === 'codex' && protocol !== 'responses') ||
      (backend === 'pi' && protocol !== 'responses' && protocol !== 'chat-completions')) {
    return 'Select a model protocol supported by your backend. Codex uses Responses. Pi supports Responses and Chat Completions.';
  }
  const suffix = protocol === 'chat-completions' ? '/v1/chat/completions' : '/v1/responses';
  if (typeof model.protocol === 'object' ? model.protocol.validateUpstream(url) !== true : !url.pathname.endsWith(suffix)) {
    return `Set the full model request URL for the selected protocol, ending in ${suffix} for the built-in transport.`;
  }
  if (model.provider === 'kimi_proxy' && model.model === 'k3' && protocol !== 'responses') {
    return 'The kimi_proxy/k3 configuration requires a fixed /v1/responses URL without a query string.';
  }
  if (model.capabilities?.tools === false) return 'Select a tool-capable model so peers can work on files and use the research Service.';
  if (model.capabilities && (!Number.isSafeInteger(model.capabilities.contextWindow) ||
      model.capabilities.contextWindow < 16 || !Number.isSafeInteger(model.capabilities.maxOutputTokens) ||
      model.capabilities.maxOutputTokens < 16 || model.capabilities.maxOutputTokens > model.capabilities.contextWindow ||
      typeof model.capabilities.reasoning !== 'boolean' || model.capabilities.tools !== true)) {
    return 'Set capabilities from your provider catalog: contextWindow, maxOutputTokens, tools: true and reasoning.';
  }
  return undefined;
}

export function checkBudget(budget: ResearchBudget, minimum = 1): ResearchBudget {
  const bounded = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
  if (!budget || !bounded(budget.workers, minimum, 32) || !bounded(budget.workMs, 10_000, 18_000_000) ||
      !bounded(budget.maxEvaluations, 1, 100) ||
      (budget.maxModelRequests !== undefined && !bounded(budget.maxModelRequests, budget.workers, 10_000))) {
    throw new ProjectPreflightError('AUTORESEARCH_BUDGET_INVALID', `Set workers between ${minimum} and 32, a valid shared time and evaluation budget, and a valid model-request cap if supplied.`);
  }
  const { workers, workMs, maxEvaluations, maxModelRequests } = budget;
  return { workers, workMs, maxEvaluations, ...(maxModelRequests === undefined ? {} : { maxModelRequests }) };
}

export default undefined;
