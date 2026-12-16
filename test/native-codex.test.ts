import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openCodex } from '../src/native/codex.js';
import type { SessionEvent } from '../src/native/contracts.js';

// Exercise real JSONL framing and child lifecycle without consulting a model or user account.
const fake = `#!/usr/bin/env node
const { createInterface } = require('node:readline');
const log = row => require('node:fs').appendFileSync('requests', JSON.stringify(row) + '\\n');
log({ pid: process.pid, argv: process.argv.slice(2), member: process.env.ANYSWARM_MEMBER });
const send = value => console.log(JSON.stringify(value));
let turn = 0, threadId = 'test-thread';
const event = (method, params) => send({ method, params: { threadId, ...params } });
const complete = status => event('turn/completed', { turn: { id: String(turn), status } });
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  log(request);
  const { id, method, params } = request;
  const answer = result => send({ id, result });
  if (method === 'initialize') answer({});
  if (method === 'thread/start') {
    if (params.model === 'invalid') return console.log('private malformed data');
    if (params.model === 'bad') return send({ id, error: { message: 'raw secret from provider' } });
    answer({ thread: {id: threadId}, sandbox:{type: params.model ?? 'workspaceWrite'} });
  }
  if (method === 'turn/start') {
    const text = params.input[0].text;
    if (text === 'disconnect') process.exit(42);
    if (text === 'hang') return;
    const turnId = String(++turn);
    if (text !== 'fast') answer({ turn: { id: turnId } });
    event('turn/started', { turn: { id: turnId } });
    if (text === 'fast') {
      event('item/completed', {turnId, item:{type:'agentMessage',text:'finished'}});
      complete('completed');
      answer({turn:{id:turnId}});
    }
  }
  if (method === 'turn/steer') {
    for (const n of [10,10,18]) event('thread/tokenUsage/updated', {tokenUsage:{total:{totalTokens:n}}});
    send({ id: 100, method: 'item/commandExecution/requestApproval', params: {} });
    event('item/completed', {threadId: 'other', turnId:'1', item:{type:'agentMessage',text:'private'}});
    answer({turnId:params.expectedTurnId});
  }
  if (method === 'turn/interrupt') {
    answer({});
    setTimeout(() => complete('interrupted'), 10);
  }
});
`;

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'native-codex-'));
  const shared = join(cwd, 'coordination');
  await mkdir(join(shared, 'shared'), { recursive: true });
  await writeFile(join(cwd, 'codex'), fake, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = cwd + ':' + path;
  t.after(async () => {
    process.env.PATH = path;
    await rm(cwd, { recursive: true, force: true });
  });
  const events: SessionEvent[] = [];
  const requests = async () => (await readFile(join(cwd, 'requests'), 'utf8')).trim().split('\n').map(x => JSON.parse(x));
  const options = { cwd, shared, run: 'run', member: 'A', event: (e: SessionEvent) => events.push(e) };
  return { options, events, requests };
}

for (const mode of ['readOnly', 'workspaceWrite', 'dangerFullAccess']) {
  test('Codex preserves ' + mode + ' through turn admission, steering and interruption', async t => {
    const { options, events, requests } = await fixture(t);
    const session = await openCodex({ ...options, model: mode });
    try {
      await session.send('start');
      await session.send('adjust');
      await session.interrupt();
      assert.deepEqual(events, [
        { type: 'started', session: 'test-thread' },
        { type: 'usage', tokens: 10 }, { type: 'usage', tokens: 8 }, { type: 'idle', interrupted: true },
      ]);
      await session.send('fast');
      await session.send('again');
      assert.deepEqual(events.slice(-2), [{ type: 'output', text: 'finished' }, { type: 'idle' }]);
    } finally {
      await session.stop();
    }
    const rows = await requests();
    assert.deepEqual(rows[0].argv, ['app-server']);
    assert.equal(rows[0].member, 'A');
    const config = rows.find(r => r.method === 'thread/start').params;
    assert.equal(config.model, mode);
    assert.equal(config.cwd, options.cwd);
    assert.equal(config.modelProvider, undefined);
    assert.equal(config.sandbox, undefined);
    assert.equal(config.config.sandbox_mode, undefined);
    assert.equal(config.approvalPolicy, undefined);
    assert.equal(config.config['features.plugins'], false);
    assert.deepEqual(config.config['sandbox_workspace_write.writable_roots'], [join(options.shared, 'shared')]);
    assert.equal(rows.find(r => r.id === 100).result.decision, 'decline');
    assert.equal(rows.find(r => r.method === 'turn/steer').params.expectedTurnId, '1');
    assert.equal(rows.find(r => r.method === 'turn/interrupt').params.turnId, '1');
    assert.equal(rows.filter(r => r.method === 'turn/start').length, 3);
    assert.throws(() => process.kill(rows[0].pid, 0), { code: 'ESRCH' });
    await assert.rejects(session.send('late'));
  });
}

test('Codex rejects unknown sandbox policies and redacts server failures before any turn', async t => {
  const { options, requests } = await fixture(t);
  await assert.rejects(openCodex({ ...options, model: 'unknown' }), /sandbox/i);
  await assert.rejects(openCodex({ ...options, model: 'invalid' }), /codex returned malformed JSON/);
  await assert.rejects(openCodex({ ...options, model: 'bad' }), error =>
    error instanceof Error && error.message.includes('thread/start') && !error.message.includes('raw secret'));
  assert.equal((await requests()).some(r => r.method === 'turn/start'), false);
});

test('Codex reports loss of the app server and rejects pending calls', async t => {
  const { options, events } = await fixture(t);
  const session = await openCodex(options);
  await assert.rejects(session.send('disconnect'));
  await session.stop();
  assert.equal(events.filter(e => e.type === 'failed').length, 1);
});

test('stopping Codex preempts a hung admission', { timeout: 15_000 }, async t => {
  const { options } = await fixture(t);
  const session = await openCodex(options);
  const call = assert.rejects(session.send('hang'));
  await new Promise(resolve => setImmediate(resolve));
  await Promise.all([call, session.stop(), session.stop()]);
});
