import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openPi } from '../src/native/pi.js';
import type { SessionEvent } from '../src/native/contracts.js';

const fakePi = `#!/usr/bin/env node
const log = request => require('node:fs').appendFileSync('log', JSON.stringify(request) + '\\n');
const emit = record => console.log(JSON.stringify(record));
let streaming = false;
log({ args: process.argv.slice(2), member: process.env.ANYSWARM_MEMBER, pid: process.pid });
require('node:readline').createInterface({input: process.stdin}).on('line', request => {
  const r = JSON.parse(request);
  log(r);
  const answer = data => emit({type:'response', id:r.id, command:r.type, success:true, data});
  if (r.type === 'get_state') answer({sessionId:'pi-s1',isStreaming:streaming});
  if (r.type === 'prompt') {
    if (r.message === 'reject') return emit({id:r.id,type:'response',command:r.type,success:false,error:'private'});
    if (r.message === 'handled') return answer({disposition:'handled'});
    if (r.message === 'queued') {
      answer({disposition:'queued'});
      emit({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'stale'}]}});
      return;
    }
    if (r.message === 'delivered') {
      answer({disposition:'queued'});
      emit({type:'message_start',message:{role:'user',content:[{type:'text',text:'delivered'}]}});
      emit({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'fresh'}]}});
      return;
    }
    streaming = true;
    answer({disposition:'started'});
    emit({type:'message_start',message:{role:'user',content:[{type:'text',text:r.message}]}});
    emit({type:'extension_ui_request', id:'ask', method:'confirm'});
    emit({type:'message_end',message:{role:'assistant',stopReason:r.message === 'error'?'error':'stop',
      errorMessage:'private', usage:{totalTokens:17},
      content:[{type:'thinking',thinking:'private'}, {type:'text',text:'hello\\u2028there'}, {type:'thinking',thinking:'private'}, {type:'text',text:42}, {type:'text',text:'done'}]}});
    emit({type:'agent_end'});
    if (r.message === 'error') emit({type:'agent_settled',aborted:false});
  }
  if (r.type === 'clear_queue') answer({});
  if (r.type === 'abort') {
    emit({type:'agent_settled',aborted:true});
    answer({});
  }
});
`;

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'free-pi-'));
  await writeFile(join(cwd, 'pi'), fakePi, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = cwd + ':' + path;
  t.after(async () => {
    process.env.PATH = path;
    await rm(cwd, { recursive: true, force: true });
  });
  const events: SessionEvent[] = [];
  const session = await openPi({
    cwd, shared: cwd, run: 'r1', member: 'a1', model: 'provider/model', event: event => events.push(event),
  });
  t.after(() => session.stop());
  const logs = async () => (await readFile(join(cwd, 'log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { events, session, logs };
}

test('Pi preserves a session, steers, reports per-message usage and waits for settlement', async t => {
  const { session, events, logs } = await fixture(t);
  await session.send('first');
  // An RPC acknowledgement can arrive before message_end in another chunk.
  // Observe the first answer before intentionally superseding it with a steer.
  for (let n = 0; n < 200 && !events.some(e => e.type === 'output'); n++)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(events.some(e => e.type === 'output'));
  await session.send('second');
  await session.interrupt();
  const requests = await logs();
  assert.deepEqual(requests[0].args, ['--mode', 'rpc', '--model', 'provider/model']);
  assert.equal(requests[0].member, 'a1');
  assert.equal(requests.filter(r => r.type === 'prompt' && r.streamingBehavior === 'steer').length, 2);
  assert.ok(requests.some(r => r.type === 'extension_ui_response' && r.id === 'ask' && r.cancelled));
  assert.deepEqual(requests.filter(r => r.type !== 'extension_ui_response').slice(-2).map(r => r.type), ['clear_queue', 'abort']);
  assert.deepEqual(events[0], { type: 'started', session: 'pi-s1' });
  assert.deepEqual(events.filter(r => r.type === 'usage').map(r => r.tokens), [17, 17]);
  assert.deepEqual(events.filter(r => r.type === 'output').map(r => r.text), ['hello\u2028there\ndone', 'hello\u2028there\ndone']);
  assert.equal(events.filter(r => r.type === 'idle').length, 1);
  await session.stop();
  assert.throws(() => process.kill(requests[0].pid, 0), { code: 'ESRCH' });
});

test('Pi handles no-turn prompts and sanitizes rejected and asynchronously failed prompts', async t => {
  const { session, events } = await fixture(t);
  await session.send('handled');
  assert.equal(events.at(-1)?.type, 'idle');
  await assert.rejects(session.send('reject'), /Pi rejected prompt/);
  await session.send('error');
  for (let n = 0; n < 100 && events.at(-1)?.type !== 'failed'; n++)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.at(-1)?.type, 'failed');
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('Pi extension launches with the selected model and hides orchestration in member sessions', async t => {
  const { pathToFileURL } = await import('node:url');
  const { default: register } = await import(pathToFileURL('plugins/pi/index.ts').href);
  let tool: { execute(...args: unknown[]): Promise<unknown> } | undefined;
  let command: { handler(...args: unknown[]): Promise<void> } | undefined;
  const requests: string[][] = [];
  const pi = {
    registerTool(input: NonNullable<typeof tool>) { tool = input; },
    registerCommand(name: string, input: NonNullable<typeof command>) { if (name === 'swarm') command = input; },
    getThinkingLevel() { return 'high'; },
    sendMessage(message: { content: string }) { assert.match(message.content, /fake-run/); },
    async exec(name: string, args: string[], { cwd }: { cwd: string }) {
      assert.equal(name, 'anyswarm');
      assert.equal(cwd, '/project');
      requests.push(args);
      return { code: 0, stdout: '{"run":"fake-run"}' };
    },
  };
  const prior = process.env.ANYSWARM_MEMBER;
  t.after(() => {
    if (prior === undefined) delete process.env.ANYSWARM_MEMBER;
    else process.env.ANYSWARM_MEMBER = prior;
  });
  process.env.ANYSWARM_MEMBER = 'a1';
  register(pi);
  assert.deepEqual([command, tool], [undefined, undefined]);
  delete process.env.ANYSWARM_MEMBER;
  register(pi);
  const ctx = { cwd: '/project', model: { provider: 'local', id: 'demo' } };
  assert.ok(command && tool);
  await command.handler('--unsafe', ctx);
  await tool.execute('call', { action: 'send', run: 'r1', member: 'a1', text: '--hello' }, undefined, undefined, ctx);
  assert.deepEqual(requests, [
    ['swarm', 'start', '--backend', 'pi', '--model', 'local/demo:high', '--', '--unsafe'],
    ['swarm', 'send', '--member', 'a1', '--', 'r1', '--hello'],
  ]);
});

test('Pi handling a steer locally cannot settle a streaming turn', async t => {
  const { session, events } = await fixture(t);
  await session.send('working');
  await session.send('handled');
  assert.equal(events.some(e => e.type === 'idle'), false);
  await session.interrupt();
  assert.equal(events.at(-1)?.type, 'idle');
});

test('Pi ignores prior generation output until queued steering is consumed', async t => {
  const { session, events } = await fixture(t);
  await session.send('first');
  await session.send('queued');
  await session.interrupt();
  assert.ok(!events.some(e => e.type === 'output' && e.text === 'stale'));
  await session.send('second');
  await session.send('delivered');
  await session.interrupt();
  assert.ok(events.some(e => e.type === 'output' && e.text === 'fresh'));
});

test('Pi status shows a safe run snapshot and clears stale counts on failure', async t => {
  const prior = process.env.ANYSWARM_MEMBER;
  delete process.env.ANYSWARM_MEMBER;
  t.after(() => { if (prior !== undefined) process.env.ANYSWARM_MEMBER = prior; });
  const { default: register } = await import((await import('node:url')).pathToFileURL('plugins/pi/index.ts').href);
  const run = 'a'.repeat(24);
  const messages: string[] = [];
  const footer: string[] = [];
  let status;
  let fail = false;
  register({
    registerTool() {},
    registerCommand(name, command) { if (name === 'swarm-status') status = command; },
    async exec(_, args) {
      assert.deepEqual(args, ['swarm', 'list', '--', run]);
      if (fail) return { code: 1, stderr: 'unavailable' };
      return { code: 0, stdout: JSON.stringify({ run, status: 'open', tokens: 42,
        members: [{ id: 'a1', status: 'failed', tokens: 42, output: 'private' }] }) };
    },
  });
  const ctx = { ui: { notify: text => messages.push(text), setStatus: (_, text) => footer.push(text) } };
  await status.handler(run, ctx);
  assert.match(messages[0], /a1.*failed.*42/);
  assert.doesNotMatch(messages[0], /private/);
  assert.match(footer[0], /1 failed.*42/);
  fail = true;
  await status.handler(run, ctx);
  assert.match(footer.at(-1), /unavailable/);
});
