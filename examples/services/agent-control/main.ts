import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSandbox, resolveSandboxConnection, workerImageFor } from '@anyswarm/anyswarm';
import { runControlDemo } from './run.js';

const executor = 'pi';
const { ANYSWARM_MODEL_URL: url, ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_TOKEN: token } = process.env;
if (!url || !model) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID');

const { lifecycleBaseUrl, apiKey, endpointHost, advertiseHost, publicUrl, image } = resolveSandboxConnection();
const result = await runControlDemo({
  executor,
  sandbox: createSandbox({ lifecycleBaseUrl, apiKey, endpointHost }),
  connection: { advertiseHost, publicUrl },
  models: { default: { provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai', model,
    upstream: { url, headers: token ? { authorization: `Bearer ${token}` } : {} } } },
  outputDir: './runs',
}, image ?? workerImageFor(executor));
console.log(JSON.stringify(result));
if (result.failure || result.close.cleanup !== 'complete') {
  process.exitCode = 1;
} else {
  const trace = await readFile(join(result.close.outputDir, 'service-calls.jsonl'), 'utf8');
  const calls = trace.trim().split('\n').map(line => JSON.parse(line)).filter(call =>
    call.service === 'agent' && call.phase === 'settled' && call.request_outcome === 'returned' && !call.error);
  assert.deepEqual(calls.map(call => call.operation), ['spawn', 'get', 'send', 'stop']);
  const [spawn, get, send, stop] = calls;
  const childId = spawn.output.agent.id;
  assert.equal(get.output.id, childId);
  assert.equal(send.output.status, 'accepted');
  assert.equal(stop.output.agentId, childId);
  assert.equal(stop.output.cleanup, 'complete');
  console.log(JSON.stringify({ childId, sendStatus: send.output.status, childCleanup: stop.output.cleanup }));
}
