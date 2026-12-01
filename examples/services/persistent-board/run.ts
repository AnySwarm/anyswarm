import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createRuntime, createSandbox, resolveSandboxConnection, runInput, ServiceRegistry, workerImageFor,
} from '@anyswarm/anyswarm';
import type { BoardEntry } from './business.js';
import { boardService, httpBoardService } from './index.js';

const executor = 'pi';
const mode = process.env.BOARD_TOOL_MODE ?? 'direct';
if (mode !== 'direct' && mode !== 'code' && mode !== 'cli') {
  throw new Error('BOARD_TOOL_MODE must be direct, code or cli');
}

const { ANYSWARM_MODEL_URL: modelUrl, ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_TOKEN: token,
  BOARD_URL: boardUrl, BOARD_TOKEN: boardToken } = process.env;
if (!modelUrl || !model) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID');
if (boardUrl && !boardToken) throw new Error('Set BOARD_TOKEN for the HTTP Board');

const connection = resolveSandboxConnection();
const image = connection.image ?? workerImageFor(executor);
const base = { model: 'default', image, writable: false, tools: mode === 'cli' ? ['bash'] : [] };
const services = new ServiceRegistry();
services.register('board', boardUrl && boardToken ? httpBoardService({ url: boardUrl, token: boardToken }) : boardService(),
  { toolMode: mode });
const profiles = {
  publisher: { ...base, services: { board: ['publish'] } },
  reader: { ...base, services: { board: ['list'] } },
};

const runtime = await createRuntime({
  executor, services, profiles, maxAgents: 2,
  sandbox: createSandbox({
    lifecycleBaseUrl: connection.lifecycleBaseUrl, apiKey: connection.apiKey, endpointHost: connection.endpointHost,
  }),
  connection: { advertiseHost: connection.advertiseHost, publicUrl: connection.publicUrl,
    modelGateway: { maxRequests: 16, maxOutputTokens: 1_024, requestTimeoutMs: 30_000 } },
  models: { default: { provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai', model,
    upstream: { url: modelUrl, headers: token ? { authorization: `Bearer ${token}` } : {} } } },
  outputDir: resolve(process.env.BOARD_OUTPUT_DIR ?? './runs'),
});

const finding = 'A durable finding from the publisher';
const publishFinding = `Use the Board to publish exactly one finding with text "${finding}".`;
const readFinding = 'Call the Board list operation. Report the newest finding and its author.';
let publisherId: string;
let readerId: string;
let replacementId: string;
let close;
try {
  const publisher = await runtime.spawn({ profile: 'publisher', requestId: 'publisher' });
  const reader = await runtime.spawn({ profile: 'reader', requestId: 'reader' });
  publisherId = publisher.id;
  readerId = reader.id;
  await runInput(runtime, publisherId, publishFinding,
    { requestId: 'publish', timeoutMs: 120_000 });
  await runInput(runtime, readerId, readFinding, { requestId: 'read', timeoutMs: 120_000 });

  const stopped = await runtime.stop(publisherId);
  assert.equal(stopped.cleanup, 'complete', 'Publisher cleanup is pending');
  const replacement = await runtime.spawn({ profile: 'reader', requestId: 'replacement' });
  replacementId = replacement.id;
  await runInput(runtime, replacementId, readFinding, { requestId: 'read-after-replacement', timeoutMs: 120_000 });
} finally {
  close = await runtime.close({ timeoutMs: 30_000 });
  console.log(JSON.stringify({ runtimeId: runtime.id, cleanup: close.cleanup, reportPath: close.reportPath }));
}
assert.equal(close.cleanup, 'complete', 'Inspect the Runtime close report before removing the Run directory');

const trace = await readFile(join(close.outputDir, 'service-calls.jsonl'), 'utf8');
type BoardCall = {
  service: string;
  phase: string;
  operation: 'publish' | 'list';
  request_outcome?: string;
  caller: { agentId: string };
  error?: unknown;
  output?: BoardEntry | BoardEntry[];
};
const calls = trace.trim().split('\n').map(line => JSON.parse(line) as BoardCall).filter(call =>
  call.service === 'board' && call.phase === 'settled' && call.request_outcome === 'returned' && !call.error);
const published = calls.filter(call => call.operation === 'publish' && call.caller.agentId === publisherId);
assert.equal(published.length, 1, 'Expected one successful publication by the publisher');
const entry = published[0].output;
assert.ok(entry && !Array.isArray(entry), 'Expected the published Board entry');
assert.equal(entry.text, finding);
assert.equal(entry.authorId, publisherId);
for (const agentId of [readerId, replacementId]) {
  assert.ok(calls.some(call => call.operation === 'list' && call.caller.agentId === agentId &&
    Array.isArray(call.output) && call.output.some(found =>
      found.id === entry.id && found.text === finding && found.authorId === publisherId)),
  `Agent ${agentId} did not read the committed finding`);
}
console.log(JSON.stringify({ entry, readerId, replacementId }));
