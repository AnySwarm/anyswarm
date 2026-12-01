import { resolveSandboxConnection, workerImageFor } from '@anyswarm/anyswarm';

function required(...names: string[]) {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  throw new Error(`Set ${names.join(' or ')} before running Substrate`);
}

export function substrateConfiguration() {
  const { image, advertiseHost, publicUrl, endpointSource: _endpointSource, executor: setupExecutor, ...sandbox } = resolveSandboxConnection({}, 'SUBSTRATE');
  // A scoped endpoint alone historically selected Kimi K3. Keep that route's
  // model identity unless the caller explicitly selects labels or a common URL.
  const legacyModelDefaults = !process.env.ANYSWARM_MODEL_URL;
  const executor = process.env.ANYSWARM_EXECUTOR ?? process.env.ANYSWARM_SUBSTRATE_EXECUTOR ?? setupExecutor ?? 'pi';
  const token = process.env.ANYSWARM_MODEL_TOKEN ?? process.env.ANYSWARM_SUBSTRATE_MODEL_TOKEN;
  const provider = process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_SUBSTRATE_MODEL_PROVIDER ?? (legacyModelDefaults ? 'kimi_proxy' : 'openai');
  const model = process.env.ANYSWARM_MODEL_ID ?? process.env.ANYSWARM_SUBSTRATE_MODEL_ID ??
    (executor === 'codex' ? required('ANYSWARM_MODEL_ID', 'ANYSWARM_SUBSTRATE_MODEL_ID') : legacyModelDefaults ? 'k3' : 'gpt-5.4');
  return {
    image: image ?? workerImageFor(executor), model: 'default', executor,
    poolSize: 3, maxRounds: 2, workTimeoutMs: 120_000, turnTimeoutMs: 30_000, closeTimeoutMs: 30_000,
    sandbox: {
      ...sandbox,
      resourceLimits: { cpu: '1', memory: '1Gi' }, commandTimeoutMs: 20_000,
    },
    connection: {
      publicUrl,
      advertiseHost: process.env.ANYSWARM_ADVERTISE_HOST ?? process.env.ANYSWARM_SUBSTRATE_HOST ?? advertiseHost,
      modelGateway: { requestTimeoutMs: 25_000, maxOutputTokens: executor === 'codex' ? null : 2048 },
    },
    models: { default: { provider, model, upstream: {
      url: required('ANYSWARM_MODEL_URL', 'ANYSWARM_SUBSTRATE_MODEL_URL'),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    } } },
  };
}
