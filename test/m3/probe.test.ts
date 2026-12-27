import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { endpoint } from './fixture.js';

test('G19: the live probe needs a completed text reply and positive usage, and fails promptly on HTTP errors', async t => {
  const peer = await endpoint(t);
  const cli = fileURLToPath(new URL('./live.js', import.meta.url));
  const text = {
    status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'PRIVATE_REPLY' }] }],
    usage: { total_tokens: 3 },
  };
  async function run(body: unknown, status = 200, success = false) {
    const index = peer.calls.length;
    const child = spawn(process.execPath, [cli], {
      timeout: 10_000,
      env: {
        ANYSWARM_M3_LIVE: '1', ANYSWARM_M3_URL: peer.url, ANYSWARM_M3_MODEL: 'loopback',
        ANYSWARM_M3_RESERVE: '10', ANYSWARM_M3_MAX_OUTPUT: '2',
        ANYSWARM_M3_INPUT: 'PRIVATE_INPUT', ANYSWARM_M3_TOKEN: 'PRIVATE_TOKEN',
      },
    });
    const closed = once(child, 'close');
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const call = await peer.call(index);
    call.respond(body, status);
    const [code, signal] = await closed;
    assert.equal(signal, null, 'A failed single turn must exit before the 50-second Run deadline');
    assert.equal(code, success ? 0 : 1);
    assert.equal(peer.calls.length, index + 1);
    assert.doesNotMatch(stdout + stderr, /PRIVATE_/);
    const result = JSON.parse(stdout);
    assert.equal(result.outcome, success ? 'completed' : 'failed');
    assert.equal(result.resources, 'released');
    assert.equal(result.execution, 'stopped');
    assert.equal(result.totals.dispatched, 1);
    assert.equal(result.attempts.at(-1).operationId, call.operation);
    return result;
  }
  const good = await run(text, 200, true);
  assert.equal(good.terminalText, true);
  assert.equal(good.totals.chargedUnits, 3);
  assert.equal(good.totals.reservedUnits, 0);
  assert.equal((await run({ usage: { total_tokens: 0 } })).terminalText, false);
  const empty = await run({ ...text, output: [] });
  assert.equal(empty.terminalText, false);
  assert.equal(empty.totals.chargedUnits, 3);
  const blank = structuredClone(text);
  blank.output[0].content[0].text = '   ';
  assert.equal((await run(blank)).terminalText, false);
  assert.equal((await run({ output: text.output, usage: text.usage })).terminalText, false);
  assert.equal((await run({ ...text, usage: { total_tokens: 0 } })).terminalText, true);
  assert.equal((await run({ ...text, usage: {} })).totals.unmetered, 1);
  assert.equal((await run({ ...text, usage: { total_tokens: 11 } })).breached, true);
  const rejected = await run({ error: 'PRIVATE_ERROR' }, 401);
  assert.equal(rejected.totals.unknown, 1);
  assert.equal(rejected.totals.reservedUnits, 10);
  assert.equal(rejected.attempts.at(-1).state, 'unknown');
});
