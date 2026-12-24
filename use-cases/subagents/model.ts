import { ProjectPreflightError, type ModelConfig } from '@anyswarm/core';

/** Read the built-in Subagents route without reading Sandbox state or contacting a provider. */
export function readSubagentsModel(executor: string): ModelConfig | undefined {
  const env = process.env;
  const setting = (name: string) => env[`ANYSWARM_${name}`] ?? env[`ANYSWARM_SUBAGENTS_${name}`];
  const url = env.ANYSWARM_MODEL_URL || env.ANYSWARM_SUBAGENTS_MODEL_URL;
  const model = env.ANYSWARM_MODEL_ID || env.ANYSWARM_SUBAGENTS_MODEL_ID || (executor === 'codex' ? undefined : 'gpt-5.4');
  if (!url || !model) return undefined;
  const protocol = setting('MODEL_PROTOCOL') ?? 'responses';
  if (protocol !== 'responses' && protocol !== 'chat-completions') {
    throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION',
      'Set ANYSWARM_MODEL_PROTOCOL or ANYSWARM_SUBAGENTS_MODEL_PROTOCOL to responses or chat-completions.');
  }
  const token = setting('MODEL_TOKEN');
  return {
    provider: setting('MODEL_PROVIDER') ?? 'openai', model, protocol,
    upstream: { url, headers: token ? { authorization: `Bearer ${token}` } : {} },
  };
}
