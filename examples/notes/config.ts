import { workerImageFor, resolveSandboxConnection } from '@luna-shi/anyswarm';

function required(...names: string[]) {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  throw new Error(`Set ${names.join(' or ')} before running the Notes Harness`);
}

const { image, advertiseHost, publicUrl, endpointSource: _endpointSource, executor: setupExecutor, ...sandbox } = resolveSandboxConnection({}, 'NOTES');
const upstream = required('ANYSWARM_MODEL_URL', 'ANYSWARM_NOTES_MODEL_URL');
const token = process.env.ANYSWARM_MODEL_TOKEN ?? process.env.ANYSWARM_NOTES_MODEL_TOKEN;
const executor = process.env.ANYSWARM_EXECUTOR ?? process.env.ANYSWARM_NOTES_EXECUTOR ?? setupExecutor ?? 'pi';
const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_NOTES_MODEL_PROVIDER ?? 'openai';
const model = process.env.ANYSWARM_MODEL_ID ?? process.env.ANYSWARM_NOTES_MODEL_ID ?? (executor === 'codex' ? required('ANYSWARM_NOTES_MODEL_ID', 'ANYSWARM_MODEL_ID') : 'gpt-5.4');

export default {
  model: 'default',
  image: image ?? workerImageFor(executor),
  outputDir: './notes-runs',
  turnTimeoutMs: 30_000,
  closeTimeoutMs: 30_000,
  executor,
  sandbox: {
    ...sandbox,
    resourceLimits: { cpu: '1', memory: '1Gi' },
    commandTimeoutMs: 20_000,
  },
  connection: { publicUrl, advertiseHost,
    modelGateway: { requestTimeoutMs: 25_000, maxOutputTokens: executor === 'codex' ? null : 4096 },
  },
  models: { default: { provider, model, upstream: {
    url: upstream, headers: token ? { authorization: `Bearer ${token}` } : {},
  } } },
};
