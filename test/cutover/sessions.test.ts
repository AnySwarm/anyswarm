import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost, openRecord, defineSwarm } from '@anyswarm/core';
import { localProvider, type ManagedDefinition } from '@anyswarm/core/adapters';
import type { Agent, Json, Medium } from '@anyswarm/core/build';
import {
  sessionProfile, type ExecutionEnvironment, type NativeInput, type NativeOutput, type NativeReply,
  type NativeSettings, type SessionIO, type SessionTool, type SessionEvent,
} from '@anyswarm/core/sessions';

const id = (requestId: string) => ({ requestId });
const limits = {
  maxMembers: 2, maxConcurrent: 1, maxSubscriptions: 0, maxQueue: 2,
  maxActivations: 4, maxRedeliveries: 0, deadlineMs: 3000, turnMs: 1000,
};
const settings: NativeSettings = {
  backend: 'codex', model: 'fixture', effort: 'medium', workspace: 'tools-only',
  baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'never-record-this',
};
const tool = (op: string): SessionTool => ({
  name: 'board_' + op, description: op, inputSchema: { type: 'object' },
  target: { medium: 'board', topic: 'entries', op },
});
const emit = (io: SessionIO, frame: NativeOutput) => io.onLine(JSON.stringify(frame));
async function call(io: SessionIO, name: string, key: string, args: Json = {}) {
  return JSON.parse((await emit(io, { type: 'call', name, id: key, arguments: args }))!) as NativeReply;
}

// Substitute only the execution environment. All lifecycle decisions, identities,
// grants, tool dispatch and receipts come from the installed public SDK.
function environment(run: (input: NativeInput, io: SessionIO) => Promise<void>): ExecutionEnvironment {
  const sessions = new Set<string>();
  return {
    provider: localProvider(),
    async execute(lease, _, io) {
      const input = JSON.parse(io.input) as NativeInput;
      assert.equal(input.self.id, lease.resourceKey);
      await emit(io, { type: 'session', backend: settings.backend,
        sessionId: lease.resourceKey, resumed: sessions.has(lease.resourceKey) });
      sessions.add(lease.resourceKey);
      await run(input, io);
      await emit(io, { type: 'final', text: 'private-final' });
      return 'settled';
    },
    async stop() { return 'stopped'; },
    async readFile() { throw new Error('No files in this test'); },
  };
}

const board: ManagedDefinition = {
  manifest: { write: { topic: 'entries', effect: 'write' }, read: { topic: 'entries', effect: 'read' } },
  run(tx, { op, input, subject }) {
    const entries = (tx.get('items') ?? []) as Json[];
    if (op === 'read') {
      assert.deepEqual(input, {}, 'Custom read accepts no extra stream routing fields');
      return entries;
    }
    tx.put('items', [...entries, { subject, input }]);
    return entries.length + 1;
  },
};

test('one session round trips custom operations, rechecks revocation and keeps raw replies private', async () => {
  const calls: NativeReply[] = [];
  const declarations: string[][] = [];
  const observations: SessionEvent[] = [];
  const worker = sessionProfile({
    environment: environment(async (start, io) => {
      declarations.push(start.tools.map(t => t.name));
      if (start.prompt === 'one') {
        calls.push(await call(io, 'board_write', 'c1', { text: 'private-fragment', author: 'forged' }));
        calls.push(await call(io, 'board_write', 'c1', { author: 'forged', text: 'private-fragment' }));
        calls.push(await call(io, 'board_write', 'c1', { text: 'different' }));
        calls.push(await call(io, 'stop', 'c2'));
      } else {
        calls.push(await call(io, 'board_write', 'c3'));
        calls.push(await call(io, 'board_read', 'c4'));
      }
    }), settings, tools: [tool('write'), tool('read')], observe: event => { observations.push(event); },
  });
  let actor: Agent;
  let medium: Medium;
  const host = createHost({ profiles: { worker }, managed: { board } });
  const handle = await host.start(defineSwarm<null>({
    name: 'withdraw',
    async setup(s) {
      const m = await s.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, id('mount'));
      actor = await s.spawn({ name: 'a', profile: 'worker' }, id('a'));
      await s.bind(actor, m, [{ topic: 'entries', ops: ['read', 'write'] }], { requestId: 'allow', ifVersion: 0 });
      await s.activate(actor, 'one', id('first'));
      medium = m;
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (event.kind === 'activation.failed') throw new Error('worker failed');
        if (event.kind !== 'activation.settled') continue;
        if (calls.length > 4) return c.finish(null, id('finish'));
        await c.bind(actor, medium, [{ topic: 'entries', ops: ['read'] }], { requestId: 'withdraw', ifVersion: 1 });
        await c.activate(actor, 'two', id('second'));
      }
    },
  }), null, limits, id('start'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.deepEqual(declarations, [['board_write', 'board_read'], ['board_read']]);
  assert.deepEqual(calls.map(r => r.ok ? r.value : r.code),
    [1, 1, 'CONFLICT', 'DENIED', 'DENIED', [{ subject: actor!.id, input: { text: 'private-fragment', author: 'forged' } }]]);
  assert.equal(observations.filter(e => e.type === 'final').length, 2);
  assert.doesNotMatch(JSON.stringify(observations), /never-record-this/);
  const bytes = await handle.exportRecord();
  assert.doesNotMatch(new TextDecoder().decode(bytes), /private-fragment|private-final|never-record-this/);
  assert.equal(openRecord(bytes).verify().verdict, 'consistent');
});

function oneTurn(env: ExecutionEnvironment) {
  return createHost({
    profiles: { worker: sessionProfile({ environment: env, settings, tools: [tool('write')] }) },
    managed: { board },
  }).start({
    name: 'one',
    async setup(s) {
      const m = await s.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, id('mount'));
      const a = await s.spawn({ name: 'peer', profile: 'worker' }, id('peer'));
      await s.bind(a, m, [{ topic: 'entries', ops: ['write'] }], { requestId: 'grant', ifVersion: 0 });
      await s.activate(a, 'go', id('start'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw new Error('failed turn');
        if (fact.kind === 'activation.settled') return c.finish(null, id('done'));
      }
    },
  }, null, limits, id('run'));
}

test('a malformed session cannot later settle successfully even when a transport swallows the error', async () => {
  const env = environment(async () => {});
  env.execute = async (_lease, _command, io) => {
    await emit(io, { type: 'session', backend: 'codex', sessionId: 'thread', resumed: false });
    await emit(io, { type: 'session', backend: 'codex', sessionId: 'swapped', resumed: true }).catch(() => {});
    await emit(io, { type: 'final', text: 'success' }).catch(() => {});
    return 'settled';
  };
  const handle = await oneTurn(env);
  const report = await handle.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.resources, 'released');
});

test('a deployment may register an external client without a built-in fallback or prompt rewrite', async () => {
  const external = { ...settings, backend: 'extension' };
  const env: ExecutionEnvironment = {
    ...environment(async () => {}),
    async execute(lease, command, io) {
      assert.equal(command.command, '/opt/extension');
      const start: NativeInput = JSON.parse(io.input);
      assert.equal(start.settings.backend, 'extension');
      assert.equal(start.prompt, 'feed');
      await emit(io, { type: 'session', sessionId: lease.resourceKey, backend: 'extension', resumed: false });
      await emit(io, { type: 'final', text: 'answer' });
      return 'settled';
    },
  };
  assert.throws(() => sessionProfile({ environment: env, settings: external, tools: [] }));
  const profile = sessionProfile({ environment: env, command: { command: '/opt/extension' }, settings: external, tools: [] });
  const handle = await createHost({ profiles: { extension: profile } }).start({
    name: 'external',
    async setup(s) {
      const a = await s.spawn({ name: 'e', profile: 'extension' }, id('e'));
      await s.activate(a, 'feed', id('go'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw new Error('failed extension');
        if (fact.kind === 'activation.settled') return c.finish(null, id('finish'));
      }
    },
  }, null, limits, id('launch'));
  assert.equal((await handle.result()).outcome, 'completed');
});

test('a stream tool pins its topic and replays a domain key across fresh call IDs', async () => {
  const replies: NativeReply[] = [];
  const events: SessionEvent[] = [];
  const append: SessionTool = {
    name: 'submit', description: 'publish', inputSchema: { type: 'object' },
    target: { medium: 'board', topic: 'out', op: 'append', stream: true },
    requestKey: () => 'save-once',
  };
  const profile = sessionProfile({ settings, tools: [append], observe: event => { events.push(event); },
    environment: environment(async (start, io) => {
      replies.push(await call(io, 'submit', 'legitimate', { data: 'saved' }));
      if (start.prompt === 'two') {
        replies.push(await call(io, 'submit', 'other', { data: 'stale' }));
        replies.push(await call(io, 'submit', 'wrong-topic', { data: 'cross', topic: 'extra' }));
      }
    }),
  });
  const handle = await createHost({ profiles: { profile } }).start({
    name: 'retry',
    async setup(s) {
      const m = await s.mount('board',
        { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['out', 'extra'] } }, id('mount'));
      const a = await s.spawn({ name: 'a', profile: 'profile' }, id('a'));
      await s.bind(a, m, ['out', 'extra'].map(topic => ({ topic, ops: ['append'] })), { ...id('grant'), ifVersion: 0 });
      await s.activate(a, 'one', id('one'));
      await s.activate(a, 'two', id('two'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      for await (const e of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (e.kind === 'activation.failed') throw new Error('worker failed');
        if (e.kind === 'activation.settled' && replies.length === 4) return c.finish(null, id('done'));
      }
    },
  }, null, limits, id('run'));
  assert.equal((await handle.result()).outcome, 'completed');
  assert.deepEqual(replies.map(r => r.ok ? 'ok' : r.code), ['ok','ok','CONFLICT','DENIED']);
  const ids = events.flatMap(e => e.type === 'result' && e.ok ? [e.operationId] : []);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 1);
  assert.equal([...openRecord(await handle.exportRecord()).history({ kind: 'medium.committed' })].length, 1);
});

test('an interrupted native lease stays pending until the environment confirms stop', async () => {
  let canConfirm = false;
  const started = Promise.withResolvers<SessionIO>();
  const env: ExecutionEnvironment = {
    ...environment(async () => {}),
    async execute(_lease, _cmd, io) {
      started.resolve(io);
      await new Promise<void>(resolve => io.signal.addEventListener('abort', () => resolve(), { once: true }));
      return 'unknown';
    },
    async stop() { return canConfirm ? 'stopped' : 'unknown'; },
  };
  const handle = await oneTurn(env);
  const io = await started.promise;
  await handle.stop(id('stop'));
  const report = await handle.result();
  assert.equal(report.outcome, 'cancelled');
  assert.equal(report.resources, 'pending');
  assert.equal(report.execution, 'unknown');
  assert.ok(io.signal.aborted);
  await assert.rejects(call(io, 'board_write', 'late', { text: 'late' }));
  canConfirm = true;
  const reconciled = await handle.reconcile(id('reconcile'));
  assert.equal(reconciled.resources, 'released');
  assert.equal(reconciled.execution, 'stopped');
});
