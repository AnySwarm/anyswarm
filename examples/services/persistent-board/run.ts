import { resolve } from 'node:path';
import { createRuntime, createSandbox, resolveSandboxConnection, runInput, ServiceRegistry, workerImageFor,
  type ServiceToolMode } from '@luna-shi/anyswarm';
import { boardService, httpBoardService } from './index.js';

const mode = process.env.BOARD_TOOL_MODE ?? 'direct';
if (!['direct', 'code', 'cli'].includes(mode)) throw new Error('BOARD_TOOL_MODE must be direct, code or cli');
const modelUrl = process.env.ANYSWARM_MODEL_URL;
const modelId = process.env.ANYSWARM_MODEL_ID;
if (!modelUrl || !modelId) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID for an authorized model endpoint');
const connection = resolveSandboxConnection();
const services = new ServiceRegistry();
services.register('board', process.env.BOARD_URL
  ? httpBoardService({ url: process.env.BOARD_URL, token: process.env.BOARD_TOKEN! })
  : boardService(), { toolMode: mode as ServiceToolMode });
const runtime = await createRuntime({
  sandbox: createSandbox({ lifecycleBaseUrl: connection.lifecycleBaseUrl, apiKey: connection.apiKey, endpointHost: connection.endpointHost }),
  connection: { advertiseHost: connection.advertiseHost, modelGateway: { maxRequests: 16, maxOutputTokens: 1024, requestTimeoutMs: 30000 } },
  executor: 'pi',
  models: { default: { provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai', model: modelId,
    upstream: { url: modelUrl, headers: process.env.ANYSWARM_MODEL_TOKEN ? { authorization: `Bearer ${process.env.ANYSWARM_MODEL_TOKEN}` } : {} } } },
  services,
  profiles: { member: {
    model: 'default', image: connection.image ?? workerImageFor('pi'), writable: false,
    tools: mode === 'cli' ? ['bash'] : [], services: { board: ['publish', 'list'] },
    addedSystemPrompt: 'Use the Board Service operations to share and verify findings. Report the actual results returned by the Service.',
  } },
  maxAgents: 2,
  outputDir: resolve(process.env.BOARD_OUTPUT_DIR ?? './runs'),
});
try {
  const publisher = await runtime.spawn({ profile: 'member', requestId: 'publisher' });
  const reader = await runtime.spawn({ profile: 'member', requestId: 'reader' });
  for (const [agentId, requestId, input] of [
    [publisher.id, 'publish', 'Publish exactly one Board finding with text "A durable finding from the publisher". Then read the Board to verify it.'],
    [reader.id, 'read', 'Read the Board and report the finding and its author.'],
  ]) {
    const result = await runInput(runtime, agentId, input, { requestId, timeoutMs: 90000 });
    console.log(JSON.stringify({ agentId, output: result.settled.output }));
  }
  await runtime.stop(publisher.id);
  const replacement = await runtime.spawn({ profile: 'member', requestId: 'replacement' });
  const result = await runInput(runtime, replacement.id, 'Read the Board. Report the durable finding left before you were created.',
    { requestId: 'read-after-replacement', timeoutMs: 90000 });
  console.log(JSON.stringify({ agentId: replacement.id, output: result.settled.output }));
} finally {
  const receipt = await runtime.close({ timeoutMs: 30000 });
  console.log(JSON.stringify({ runtimeId: runtime.id, cleanup: receipt.cleanup, report: receipt.reportPath }));
}
