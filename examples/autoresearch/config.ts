import { ProjectPreflightError, resolveSandboxConnection, workerImageFor, type ExecutorSelection,
  type ModelConfig, type RuntimeConnectionOptions, type SandboxConfig } from '@anyswarm/core';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Evaluator } from './research-service.js';

export interface ResearchBudget {
  workers: number;
  workMs: number;
  maxModelRequests?: number;
  maxEvaluations: number;
}

export interface ResearchConfiguration {
  targetPath?: string;
  requiredFiles?: readonly string[];
  goal: string;
  direction: 'max' | 'min';
  targetScore?: number;
  budget: ResearchBudget;
  evaluator: Evaluator;
  executor: ExecutorSelection;
  image: string;
  model: ModelConfig;
  sandbox: SandboxConfig;
  connection: RuntimeConnectionOptions;
  evaluationTimeoutMs?: number;
  closeTimeoutMs?: number;
  restrictNetwork?: boolean;
}

export const demoBudget: Readonly<ResearchBudget> = Object.freeze({
  workers: 4, workMs: 720_000, maxEvaluations: 8,
});
export function frontierBudget(saved: ResearchBudget = demoBudget): ResearchBudget {
  const { workers, workMs, maxEvaluations } = saved;
  return checkBudget({ workers, workMs, maxEvaluations }, 4);
}
export const demoGoal = 'Solve the official FrontierCS-2 binary_fuse_filter task described in README.md. The 8-bit and 16-bit population routines in include/binaryfusefilter.h are stubs. Implement both routines and send a complete first patch to public train promptly. If a local C compiler is unavailable, use train for compile and correctness feedback. Then explore memory, construction or lookup performance. Change only include/, coordinate directly and review peers’ patches against the official public train feedback.';
export const demoCloseTimeoutMs = 365_000;

export function frontierHome() {
  return resolve(process.env.ANYSWARM_AUTORESEARCH_STATE_DIR ??
    join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'anyswarm', 'autoresearch', 'frontiercs2'));
}

export function defaultResearchConnection() {
  const saved = resolveSandboxConnection({}, 'AUTORESEARCH');
  return {
    executor: saved.executor ?? 'pi',
    image: saved.image ?? workerImageFor(saved.executor ?? 'pi'),
    sandbox: {
      lifecycleBaseUrl: saved.lifecycleBaseUrl, apiKey: saved.apiKey,
      useServerProxy: saved.useServerProxy, egressMode: saved.egressMode,
      resourceLimits: { cpu: '2', memory: '4Gi' },
    },
    connection: { publicUrl: saved.publicUrl, advertiseHost: saved.advertiseHost },
  } satisfies Pick<ResearchConfiguration, 'executor' | 'image' | 'sandbox' | 'connection'>;
}

export function kimiModel(): ModelConfig {
  const url = process.env.ANYSWARM_MODEL_URL;
  if (!url) throw new ProjectPreflightError('AUTORESEARCH_MODEL_REQUIRED', 'Set ANYSWARM_MODEL_URL for the Kimi K3 route and ANYSWARM_MODEL_TOKEN if required by your proxy.');
  const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? 'kimi_proxy';
  const model = process.env.ANYSWARM_MODEL_ID ?? 'k3';
  if (provider !== 'kimi_proxy' || model !== 'k3') {
    throw new ProjectPreflightError('AUTORESEARCH_K3_REQUIRED', 'Select the kimi_proxy/k3 model for the FrontierCS-2 demo.');
  }
  const endpoint = URL.canParse(url) ? new URL(url) : undefined;
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/v1/responses')) {
    throw new ProjectPreflightError('AUTORESEARCH_MODEL_URL_INVALID',
      'Set ANYSWARM_MODEL_URL to a fixed HTTP(S) /v1/responses endpoint without credentials, query or fragment.');
  }
  const token = process.env.ANYSWARM_MODEL_TOKEN;
  return { provider, model, upstream: { url: endpoint.href, headers: token ? { authorization: `Bearer ${token}` } : {} } };
}

export function checkBudget(budget: ResearchBudget, minimum = 1): ResearchBudget {
  const bounded = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
  if (!budget || !bounded(budget.workers, minimum, 8) || !bounded(budget.workMs, 10_000, 18_000_000) ||
      !bounded(budget.maxEvaluations, 1, 100) ||
      (budget.maxModelRequests !== undefined && !bounded(budget.maxModelRequests, budget.workers, 10_000))) {
    throw new ProjectPreflightError('AUTORESEARCH_BUDGET_INVALID', 'Set a valid shared worker, time and evaluation budget, and a valid model-request cap if supplied.');
  }
  const { workers, workMs, maxEvaluations, maxModelRequests } = budget;
  return { workers, workMs, maxEvaluations, ...(maxModelRequests === undefined ? {} : { maxModelRequests }) };
}

export default undefined;
