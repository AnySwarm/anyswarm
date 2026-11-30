import './environment.js';
import { fileURLToPath } from 'node:url';
import { workerImageFor, resolveSandboxConnection } from '@luna-shi/anyswarm';

const { image, advertiseHost, publicUrl, endpointSource: _endpointSource, ...sandbox } = resolveSandboxConnection({}, 'SUBAGENTS');
const token = process.env.ANYSWARM_MODEL_TOKEN ?? process.env.ANYSWARM_SUBAGENTS_MODEL_TOKEN;
const executor = process.env.ANYSWARM_EXECUTOR ?? process.env.ANYSWARM_SUBAGENTS_EXECUTOR ?? 'pi';
const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_SUBAGENTS_MODEL_PROVIDER ?? 'openai';
const model = process.env.ANYSWARM_MODEL_ID ?? process.env.ANYSWARM_SUBAGENTS_MODEL_ID ?? 'gpt-5.4';

export default {
  model: 'default',
  maxAgents: Number(process.env.ANYSWARM_SUBAGENTS_MAX_AGENTS ?? 4),
  maxDepth: Number(process.env.ANYSWARM_SUBAGENTS_MAX_DEPTH ?? 3),
  image: image ?? workerImageFor(executor),
  outputDir: fileURLToPath(new URL('./subagents-runs/', import.meta.url)),
  workTimeoutMs: 120_000,
  closeTimeoutMs: 30_000,
  executor,
  sandbox: {
    ...sandbox,
    resourceLimits: { cpu: '1', memory: '1Gi' },
    commandTimeoutMs: 20_000,
  },
  connection: { publicUrl, advertiseHost,
    modelGateway: { requestTimeoutMs: 25_000, maxOutputTokens: executor === 'codex' ? null : 2048 },
  },
  models: { default: { provider, model, upstream: {
    url: process.env.ANYSWARM_MODEL_URL ?? process.env.ANYSWARM_SUBAGENTS_MODEL_URL ?? '',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  } } },
};
