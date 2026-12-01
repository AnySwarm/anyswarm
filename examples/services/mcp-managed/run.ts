import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRuntime, runInput } from '@anyswarm/anyswarm';
import { hostOptions } from './host.js';

const directory = resolve(process.env.DEMO_STORAGE_DIR ?? './runs');
await mkdir(directory, { recursive: true, mode: 0o700 });
const processUrl = `http://127.0.0.1:${process.env.DEMO_PROCESS_PORT ?? 8897}`;
const runtime = await createRuntime(hostOptions(directory, processUrl, true));
let turn;
let close;
try {
  const reader = await runtime.spawn({ profile: 'reader', requestId: 'reader' });
  turn = await runInput(runtime, reader.id,
    'Call findings.describe and process.read once each. Compare their message fields and report both results. Use the Service tools directly.',
    { requestId: 'read-findings', timeoutMs: 180000 });
} finally {
  close = await runtime.close({ timeoutMs: 30000 });
  console.log(JSON.stringify({ runtimeId: runtime.id, turn, close, reportPath: close.reportPath }));
}
assert.equal(close.cleanup, 'complete');
const calls = (await readFile(join(directory, runtime.id, 'service-calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const mcp = calls.find(call => call.phase === 'settled' && call.service === 'findings' && call.operation === 'describe' && call.meta?.requestOutcome === 'returned');
const processRead = calls.find(call => call.phase === 'settled' && call.service === 'process' && call.operation === 'read' && call.meta?.requestOutcome === 'returned');
assert.equal(mcp?.output.message, 'A committed process finding');
assert.equal(processRead?.output.message, mcp.output.message);
assert.ok(mcp.content.some((block: { type: string }) => block.type === 'image'));
assert.ok(mcp.content.some((block: { type: string }) => block.type === 'text'));
console.log(JSON.stringify({ verified: true, structuredResult: mcp.output, contentTypes: mcp.content.map((block: { type: string }) => block.type), processResult: processRead.output }));
