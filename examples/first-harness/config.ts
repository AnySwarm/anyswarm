import * as sdk from '@luna-shi/anyswarm';
import type { ModelConfig, RuntimeConnectionOptions, SandboxConfig } from '@luna-shi/anyswarm';

const env = process.env;
const resolved = sdk.resolveSandboxConnection();
const sandbox: SandboxConfig = {
  lifecycleBaseUrl: resolved.lifecycleBaseUrl, apiKey: resolved.apiKey, endpointHost: resolved.endpointHost,
};

const protocol = env.ANYSWARM_MODEL_PROTOCOL ?? 'responses';
if (!['responses', 'chat-completions'].includes(protocol)) {
  throw new Error('Select responses, or use chat-completions with the SDK that supports it.');
}
const contextWindow = env.ANYSWARM_CONTEXT_WINDOW === undefined ? undefined : Number(env.ANYSWARM_CONTEXT_WINDOW);
if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 2048)) {
  throw new Error('ANYSWARM_CONTEXT_WINDOW must be the configured model context limit, at least 2048 tokens.');
}
const model: ModelConfig = {
  provider: env.ANYSWARM_MODEL_PROVIDER ?? 'openai',
  model: env.ANYSWARM_MODEL_ID ?? 'gpt-5-mini',
  upstream: { url: env.ANYSWARM_MODEL_URL ?? '', headers: env.ANYSWARM_MODEL_TOKEN ? { authorization: `Bearer ${env.ANYSWARM_MODEL_TOKEN}` } : {} },
  ...(protocol === 'chat-completions' ? { protocol } : {}),
  ...(contextWindow ? { capabilities: { contextWindow, maxOutputTokens: 1024, tools: true, reasoning: false } } : {}),
};
const connection: RuntimeConnectionOptions = {
  advertiseHost: resolved.advertiseHost,
  modelGateway: { requestTimeoutMs: 90_000, maxOutputTokens: 1024, maxRequests: 32 },
};
const image = resolved.image ?? `${sdk.DEFAULT_WORKER_IMAGE}-pi`;

export default { sandbox, connection, executor: 'pi' as const, image, channel: env.ANYSWARM_FIRST_CHANNEL, model: 'default', models: { default: model } };
