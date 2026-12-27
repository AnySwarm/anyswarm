import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { dispatchTool, type Executor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import type { Agent, AgentPort, Medium, Program } from '../../src/build/index.js';
import { codexSessionExecutor } from '../../src/codex/index.js';
import { codexExecutor, directoryProvider } from '../../src/process/index.js';
import { createHost } from '../../src/run/index.js';
import { reviewRevisions } from '../../examples/swarm-program/codex.js';

const id = (requestId: string) => ({ requestId });
const limits = {
  maxMembers: 2, maxConcurrent: 2, maxQueue: 4, maxSubscriptions: 2,
  maxActivations: 6, maxRedeliveries: 1, turnMs: 5_000, deadlineMs: 12_000,
};

test('successful void AgentPort acknowledgements have a JSON reply', async () => {
  let calls = 0;
  const port = { async ack() { calls++; } } as unknown as AgentPort;
  assert.deepEqual(await dispatchTool(port, '{"method":"ack","args":[]}'), { ok: true, value: null });
  assert.equal(calls, 1);
});

// These app-servers are actual children of the supervised bridge. Exercise
// approval refusal, early notifications, mismatched IDs and model text that
// looks like a command. Keep the observation file outside managed workspaces.
function fixture(t: TestContext, mode = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'anyswarm-codex-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binary = join(root, 'codex');
  const log = join(root, 'requests');
  writeFileSync(log, '');
  writeFileSync(binary, '#!' + process.execPath + '\n' + `
    const send = data => console.log(JSON.stringify(data));
    const mode = ${JSON.stringify(mode)};
    const thread = require('node:path').basename(process.cwd());
    let turn, revision;
    const input = require('node:readline').createInterface({ input: process.stdin });
    if (process.argv[2] === 'exec') {
      require('node:fs').appendFileSync(${JSON.stringify(log)}, '{"text":"unexpected CLI launch"}\\n');
      process.exit(2);
    }
    if (process.argv[2] !== 'app-server' || process.env.ANYSWARM_CODEX_SETTINGS) process.exit(2);
    input.on('line', line => {
      const { id, method, params, result } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: {} });
      if (method === 'thread/start' || method === 'thread/resume') {
        if (params.approvalPolicy !== 'never' || params.sandbox !== 'read-only' || params.cwd !== process.cwd())
          process.exit(3);
        if (method === 'thread/resume' && params.threadId !== thread) process.exit(4);
        const resumed = mode === 'mismatch' && method === 'thread/resume' ? 'different' : thread;
        const sandbox = { type: mode === 'unsafe' ? 'workspaceWrite' : 'readOnly', networkAccess: false };
        send({ id, result: { thread: { id: resumed }, sandbox } });
      }
      if (method === 'turn/start') {
        const text = params.input[0].text;
        if (params.threadId !== thread || !text) process.exit(5);
        require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({thread,text}) + '\\n');
        if (mode === 'large') revision = JSON.parse(text).revision;
        turn = id;
        send({ id: 'approval', method: 'item/commandExecution/requestApproval' });
      }
      if (id === 'approval') {
        if (result.decision !== 'decline') process.exit(6);
        const item = (turnId, phase, text) => send({ method:'item/completed',
          params: { threadId: thread, turnId, item: { type:'agentMessage', phase, text } } });
        item(turn, 'final_answer', mode === 'large' ? String(revision).repeat(33000) : '{"method":"stop","args":[]}');
        item(turn, 'commentary', 'discard commentary');
        item('other', 'final_answer', 'wrong turn');
        send({ method: 'turn/completed', params: { threadId: thread,
          turn: { id: turn, status: mode === 'interrupted' ? 'interrupted' : 'completed' } } });
        send({ id: turn, result: { turn: { id: turn } } });
      }
    });
  `, { mode: 0o700 });
  const executor = codexSessionExecutor({ root, binary, medium: 'work', topic: 'out' });
  const provider = directoryProvider({ root });
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { thread: string; text: string });
  return { root, binary, executor, provider, requests };
}

const stream = { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['in', 'out'] } } as const;

function twoTurns(count: number): Program<null> {
  let medium: Medium;
  const agents: Agent[] = [];
  return {
    name: 'turns',
    async setup(s) {
      medium = await s.mount('work', stream, id('medium'));
      for (let i = 0; i < count; i++) {
        const agent = await s.spawn({ name: 'reader-' + i, profile: 'reader' }, id('spawn' + i));
        agents.push(agent);
        await s.bind(agent, medium, [{ topic: 'out', ops: ['append'] }], { ...id('grant' + i), ifVersion: 0 });
        await s.activate(agent, 'first-' + i, id('start' + i));
      }
    },
    async controller(c) {
      const snapshot = await c.snapshot();
      for (const [i, agent] of agents.entries()) await c.activate(agent, 'next-' + i, id('next' + i));
      let settled = 0;
      for await (const event of c.watch(c.run, { after: snapshot.cursor, signal: c.signal })) {
        if (event.kind === 'activation.failed') throw Error('Codex turn failed');
        if (event.kind === 'activation.settled' && ++settled === 2 * count) {
          const page = await c.readTopic({ medium, topic: 'out' }, { after: 'beginning', limit: 8 }, id('out'));
          return c.finish(page.items.map(item => item.data), id('finish'));
        }
      }
    },
  };
}

test('parallel Codex members reuse only their own thread and treat model output as data', async t => {
  const f = fixture(t);
  const host = createHost({ profiles: { reader: f } });
  const handle = await host.start(twoTurns(2), null, limits, id('run'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.deepEqual(report.result, Array(4).fill('{"method":"stop","args":[]}'));
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
  const requests = f.requests();
  assert.equal(new Set(requests.map(r => r.thread)).size, 2);
  for (const i of [0, 1]) {
    const thread = requests.find(r => r.text === 'first-' + i)!.thread;
    assert.deepEqual(requests.filter(r => r.thread === thread).map(r => r.text), ['first-' + i, 'next-' + i]);
  }
  const bytes = await handle.exportRecord();
  assert.doesNotMatch(new TextDecoder().decode(bytes), /first-0|next-1/);
  assert.equal(openRecord(bytes).verify().verdict, 'consistent');
  assert.equal(readdirSync(f.root, { withFileTypes: true }).filter(e => e.isDirectory()).length, 0);
});

test('a lost ack replays the committed receipt without another Codex request', async t => {
  const f = fixture(t);
  let attempts = 0;
  const executor: Executor = {
    ...f.executor,
    dispatch(x, a, cause, port, signal, settle) {
      return f.executor.dispatch(x, a, cause, {
        ...port,
        async ack(...args) {
          if (++attempts === 1) throw Error('fail before consumption is recorded');
          return port.ack(...args);
        },
      }, signal, settle);
    },
  };
  const host = createHost({ profiles: { reader: { ...f, executor } } });
  const handle = await host.start({
    name: 'retry',
    async setup(s) {
      const m = await s.mount('work', stream, id('medium'));
      const a = await s.spawn({ name: 'reader', profile: 'reader' }, id('spawn'));
      await s.bind(a, m, [
        { topic: 'in', ops: ['read', 'subscribe'] }, { topic: 'out', ops: ['append'] },
      ], { ...id('grant'), ifVersion: 0 });
      await s.wakeOn(a, { source: { medium: m, topic: 'in' }, after: 'now' }, id('watch'));
      await s.invoke(m, 'append', { topic: 'in', data: 'review' }, id('source'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (event.kind === 'subscription.blocked') throw Error('ack failed');
        if (event.kind === 'activation.settled') return c.finish(null, id('finish'));
      }
    },
  }, null, limits, id('run'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(attempts, 2);
  assert.deepEqual(f.requests().map(r => r.text), ['review']);
  const record = openRecord(await handle.exportRecord());
  assert.equal([...record.history({ kind: 'subscription.acked' })].length, 1);
  assert.equal([...record.history({ kind: 'medium.committed' })].length, 2);
  assert.equal(record.verify().verdict, 'consistent');
});

test('unexpected policy, interrupted completion and wrong resumed identity never publish a result', async t => {
  for (const mode of ['unsafe', 'interrupted', 'mismatch']) {
    const f = fixture(t, mode);
    const host = createHost({ profiles: { reader: f } });
    const handle = await host.start(twoTurns(1), null, limits, id('run'));
    const report = await handle.result();
    assert.equal(report.outcome, 'failed', mode);
    assert.equal(report.resources, 'released');
    const record = openRecord(await handle.exportRecord());
    assert.equal([...record.history({ kind: 'medium.committed' })].length, mode === 'mismatch' ? 1 : 0);
    if (mode === 'unsafe') assert.equal(f.requests().length, 0);
  }
});

test('two subscribers independently review two revisions and close after both acknowledgements', async t => {
  const f = fixture(t);
  const report = await reviewRevisions(f.root, 'before', 'after', { binary: f.binary });
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  const answers = Array(2).fill('{"method":"stop","args":[]}');
  assert.deepEqual(report.result, { correctness: answers, cost: answers });
  const requests = f.requests();
  const threads = new Set(requests.map(r => r.thread));
  assert.equal(threads.size, 2);
  for (const thread of threads)
    assert.deepEqual(requests.filter(r => r.thread === thread).map(r => JSON.parse(r.text).draft), ['before', 'after']);
});

test('an app-server session cannot be resumed by durable Host recovery', async t => {
  const f = fixture(t);
  const host = createHost({ profiles: { reader: f }, directory: join(f.root, 'runs'), durable: true, version: 'one' });
  let allocated = false;
  f.provider.allocate = async () => { allocated = true; throw Error('unexpected lease'); };
  const handle = await host.start({
    name: 'unsupported',
    async setup(s) {
      await s.spawn({ name: 'reader', profile: 'reader' }, id('request'));
    },
  }, null, limits, id('run'));
  const result = await handle.result();
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(result.result, { reason: 'UNSUPPORTED' });
  assert.equal(allocated, false);
  assert.equal(f.requests().length, 0);
});

test('an unverified or read-only append target is rejected before starting Codex or invoking it', async t => {
  for (const ownership of ['attached', 'owned'] as const) for (const make of [codexExecutor, codexSessionExecutor]) {
    const f = fixture(t);
    let invocations = 0;
    const executor = make({ root: f.root, binary: f.binary, medium: 'work', topic: 'out' });
    const host = createHost({
      profiles: { reader: { provider: f.provider, executor } },
      attached: {
        board: () => ({
          capabilities: [],
          manifest: { append: { topic: 'out', effect: 'write' } },
          async invoke() { invocations++; return { value: null, effect: 'unverified' }; },
          async disconnect() {},
        }),
      },
      managed: {
        board: {
          manifest: { append: { topic: 'out', effect: 'read' } },
          run() { invocations++; return null; },
        },
      },
    });
    const handle = await host.start({
      name: 'wrong-destination',
      async setup(s) {
        const medium = await s.mount('work', { adapter: 'board', ownership, config: {} }, id('work'));
        const reader = await s.spawn({ name: 'a', profile: 'reader' }, id('reader'));
        await s.bind(reader, medium, [{ topic: 'out', ops: ['append'] }], { ...id('grant'), ifVersion: 0 });
        await s.activate(reader, 'do not send', id('start'));
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal }))
          if (event.kind === 'activation.failed') throw Error('unsafe target');
      },
    }, null, limits, id('run'));
    const report = await handle.result();
    assert.equal(report.outcome, 'failed');
    assert.equal(report.resources, 'released');
    assert.equal(f.requests().length, 0);
    assert.equal(invocations, 0);
  }
});

test('both reviewers return their complete ordered replies across the page byte limit', async t => {
  const f = fixture(t, 'large');
  const report = await reviewRevisions(f.root, 'before', 'after', { binary: f.binary });
  assert.equal(f.requests().length, 4);
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  const answers = ['0'.repeat(33000), '1'.repeat(33000)];
  assert.deepEqual(report.result, { correctness: answers, cost: answers });
});
