import { workerImageFor, resolveSandboxConnection } from '@anyswarm/anyswarm';

function required(...names: string[]) {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  throw new Error(`Set ${names.join(' or ')} before running the TaskPool Harness`);
}

const { image, advertiseHost, publicUrl, endpointSource: _endpointSource, executor: setupExecutor, ...sandbox } = resolveSandboxConnection({}, 'TASKPOOL');
const upstream = required('ANYSWARM_MODEL_URL', 'ANYSWARM_TASKPOOL_MODEL_URL');
const token = process.env.ANYSWARM_MODEL_TOKEN ?? process.env.ANYSWARM_TASKPOOL_MODEL_TOKEN;
const executor = process.env.ANYSWARM_EXECUTOR ?? process.env.ANYSWARM_TASKPOOL_EXECUTOR ?? setupExecutor ?? 'pi';
const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_TASKPOOL_MODEL_PROVIDER ?? 'openai';
const model = process.env.ANYSWARM_MODEL_ID ?? process.env.ANYSWARM_TASKPOOL_MODEL_ID ?? (executor === 'codex' ? required('ANYSWARM_TASKPOOL_MODEL_ID', 'ANYSWARM_MODEL_ID') : 'gpt-5.4');

export default {
  model: 'default',
  capacity: Number(process.env.ANYSWARM_TASKPOOL_CAPACITY ?? 2),
  image: image ?? workerImageFor(executor),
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
    url: upstream, headers: token ? { authorization: `Bearer ${token}` } : {},
  } } },
};
