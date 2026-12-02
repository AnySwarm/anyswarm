import { resolveSandboxConnection, workerImageFor } from '@anyswarm/core';

const { image, advertiseHost, publicUrl, endpointSource: _source, executor: installedExecutor, ...sandbox } = resolveSandboxConnection({}, 'CODE');
const upstream = process.env.ANYSWARM_CODE_MODEL_URL ?? process.env.ANYSWARM_MODEL_URL;
if (!upstream) throw new Error('Set ANYSWARM_MODEL_URL or ANYSWARM_CODE_MODEL_URL before running Code');
const token = process.env.ANYSWARM_CODE_MODEL_TOKEN ?? process.env.ANYSWARM_MODEL_TOKEN;
const executor = process.env.ANYSWARM_CODE_EXECUTOR ?? process.env.ANYSWARM_EXECUTOR ?? installedExecutor ?? 'pi';
const model = process.env.ANYSWARM_CODE_MODEL_ID ?? process.env.ANYSWARM_MODEL_ID ?? 'gpt-5.4';

export default {
  executor,
  image: image ?? workerImageFor(executor),
  sandbox: { ...sandbox, resourceLimits: { cpu: '1', memory: '1Gi' } },
  connection: { publicUrl, advertiseHost },
  models: { default: {
    provider: process.env.ANYSWARM_CODE_MODEL_PROVIDER ?? process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai', model,
    upstream: { url: upstream, headers: token ? { authorization: `Bearer ${token}` } : {} },
  } },
};
