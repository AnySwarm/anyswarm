import { workerImageFor, resolveSandboxConnection, type CreateRuntimeOptions, type SandboxConfig } from '@anyswarm/anyswarm';

export interface HandoffConfig extends Pick<CreateRuntimeOptions, 'executor' | 'models' | 'connection'> {
  sandbox: SandboxConfig;
  image: string;
  outputDir: string;
  workTimeoutMs: number;
  cleanupTimeoutMs: number;
  externalMessages?: { url: string; token: string };
}

function required(...names: string[]) {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  throw new Error(`Set ${names.join(' or ')} before running the handoff example`);
}

export function handoffConfig(): HandoffConfig {
  const { image, advertiseHost, publicUrl, endpointSource: _endpointSource, executor: setupExecutor, ...sandbox } = resolveSandboxConnection({}, 'SDK');
  const executor = process.env.ANYSWARM_EXECUTOR ?? process.env.ANYSWARM_SDK_EXECUTOR ?? setupExecutor ?? 'pi';
  if (executor !== 'pi' && executor !== 'codex') throw new Error('Use pi or codex for ANYSWARM_SDK_EXECUTOR');
  const token = process.env.ANYSWARM_MODEL_TOKEN ?? process.env.ANYSWARM_SDK_MODEL_TOKEN;
  const externalUrl = process.env.ANYSWARM_SDK_MESSAGE_URL;
  return {
    image: image ?? workerImageFor(executor),
    outputDir: process.env.ANYSWARM_SDK_OUTPUT ?? './handoff-runs',
    workTimeoutMs: 60_000,
    cleanupTimeoutMs: 30_000,
    ...(externalUrl ? { externalMessages: { url: externalUrl, token: required('ANYSWARM_SDK_MESSAGE_TOKEN') } } : {}),
    executor,
    sandbox: {
      ...sandbox,
      resourceLimits: { cpu: '1', memory: '1Gi' },
      },
    connection: { publicUrl, advertiseHost,
      modelGateway: { requestTimeoutMs: 25_000,
      maxOutputTokens: executor === 'codex' ? null : 4096 },
    },
    models: { default: {
      provider: process.env.ANYSWARM_MODEL_PROVIDER ?? process.env.ANYSWARM_SDK_MODEL_PROVIDER ?? 'openai',
      model: process.env.ANYSWARM_MODEL_ID ?? process.env.ANYSWARM_SDK_MODEL_ID ?? (executor === 'codex' ? required('ANYSWARM_SDK_MODEL_ID', 'ANYSWARM_MODEL_ID') : 'gpt-5.4'),
      upstream: { url: required('ANYSWARM_MODEL_URL', 'ANYSWARM_SDK_MODEL_URL'), headers: token ? { authorization: `Bearer ${token}` } : {} },
    } },
  };
}
