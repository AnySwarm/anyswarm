import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineMedium } from '@anyswarm/core/build';

const operation = (effect: 'read' | 'write') => ({
  topic: 'state',
  effect,
  description: effect,
  inputSchema: { type: 'object' as const, properties: {}, additionalProperties: false },
});
const declaration = () =>
  defineMedium({
    name: 'board',
    operations: { read: operation('read'), write: operation('write') },
    roles: { reader: ['read'], writer: ['read', 'write'] },
    run: () => null,
  });

test('one Medium operation table supplies immutable grants and tool routes', () => {
  const board = declaration();
  const read = board.forRole('reader');
  assert.equal(read.descriptor, board);
  assert.deepEqual(read.grants, [{ topic: 'state', ops: ['read'] }]);
  assert.deepEqual(
    read.tools.map((t) => [t.name, t.target]),
    [['board_read', { medium: 'board', topic: 'state', op: 'read' }]],
  );
  assert.deepEqual(board.only('read'), read);
  assert.deepEqual(board.managed.manifest, {
    read: { topic: 'state', effect: 'read' },
    write: { topic: 'state', effect: 'write' },
  });
  assert.throws(() => (read.grants[0].ops as string[]).push('write'));
  assert.throws(() => Object.assign(read.tools[0].inputSchema as object, { type: 'string' }));
  assert.throws(() => board.only('missing'), { code: 'INVALID' });
  assert.throws(() => board.forRole('unknown'), { code: 'INVALID' });
});

test('descriptor declarations reject invalid operations and conflicting native tool names', () => {
  assert.throws(
    () =>
      defineMedium({
        name: 'board',
        operations: { read: operation('read'), write: { ...operation('write'), name: 'board_read' } },
        run: () => null,
      }),
    { code: 'CONFLICT' },
  );
  assert.throws(
    () =>
      defineMedium({
        name: 'board',
        operations: { read: operation('read') },
        roles: { reader: ['write'] },
        run: () => null,
      }),
    { code: 'INVALID' },
  );
  assert.throws(() => defineMedium({ name: '', operations: { read: operation('read') }, run: () => null }), {
    code: 'INVALID',
  });
  assert.throws(() => declaration().only('read', 'read'), { code: 'CONFLICT' });
});

test('the migrated Board preserves passive peer reads, trusted authors and manual stop', async () => {
  const { runBoard, boardProgram } = await import('../examples/swarm-program/expressiveness/board.js');
  const { program } = boardProgram(['a', 'b']);
  assert.equal(program.controller, undefined);
  const result = await runBoard(4);
  assert.equal(result.report.outcome, 'cancelled');
  assert.equal(result.report.resources, 'released');
  assert.equal(result.report.unresolved.length, 0);
  assert.equal(result.calls.length, 12);
  assert.equal(
    result.facts.some((f) => f.kind.startsWith('subscription.')),
    false,
  );
  assert.equal(
    result.facts.some((f) => f.kind === 'medium.committed'),
    false,
  );
});

test('a released Board Run cannot pass without every peer combination', async () => {
  const { runBoard, verifyBoard } = await import('../examples/swarm-program/expressiveness/board.js');
  const result = await runBoard(2);
  const omitted = result.calls.filter(
    (call) =>
      !(
        call.op === 'write' &&
        call.subject === Object.keys(result.fragments)[0] &&
        String((call.input as { text: string }).text).includes('+')
      ),
  );
  assert.throws(() => verifyBoard(omitted, result.fragments), /Missing combined publication/);
});

test('declared role tools reach the native input and a missing required route fails before dispatch', async () => {
  const { startSwarm } = await import('@anyswarm/core');
  const { localProvider } = await import('@anyswarm/core/adapters');
  const { sessionProfile } = await import('@anyswarm/core/sessions');
  const board = declaration();
  const inputs: string[][] = [];
  const profile = (missing: boolean) =>
    sessionProfile({
      command: { command: 'fixture' },
      ...(missing ? { tools: [] } : {}),
      settings: {
        backend: 'fixture',
        model: 'local',
        workspace: 'tools-only',
        effort: 'medium',
        baseUrl: 'http://127.0.0.1:1',
        apiKey: 'fixture-only',
      },
      environment: {
        provider: localProvider(),
        async execute(_lease, _command, io) {
          const frame = JSON.parse(io.input);
          inputs.push(frame.tools.map((t: { name: string }) => t.name));
          await io.onLine(
            JSON.stringify({ type: 'session', backend: 'fixture', sessionId: 'one', resumed: false }),
          );
          const reply = await io.onLine(
            JSON.stringify({ type: 'call', id: 'attempt', name: 'board_write', arguments: {} }),
          );
          assert.equal(JSON.parse(reply!).ok, false);
          await io.onLine(JSON.stringify({ type: 'final', text: 'read only' }));
          return 'settled';
        },
        async stop() {
          return 'stopped';
        },
        async readFile() {
          throw Error('unused');
        },
      },
    });
  for (const missing of [false, true]) {
    const run = await startSwarm(
      { profiles: { reader: profile(missing) }, timeout: '3s', until: 'initial-turns' },
      async (s) => {
        await s.spawn({ name: 'reader', profile: 'reader', use: [board.forRole('reader')], prompt: 'check' });
      },
    );
    const report = await run.result();
    assert.equal(report.outcome, missing ? 'failed' : 'completed');
    assert.equal(report.resources, 'released');
    if (missing) {
      assert.equal(report.problem?.stage, 'tools');
      assert.equal(report.problem?.tool, 'board_read');
      assert.equal(report.problem?.member, 'reader');
      assert.equal(report.problem?.code, 'UNSUPPORTED');
    }
    assert.deepEqual(inputs, [['board_read']]);
  }
});

test('a denied binding leaves no partial activation or lease on a previously prepared member', async () => {
  const { startSwarm } = await import('@anyswarm/core');
  const { localProvider, scriptExecutor } = await import('@anyswarm/core/adapters');
  const board = declaration();
  let dispatches = 0;
  const run = await startSwarm(
    {
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(() => {
            dispatches++;
          }),
          ceiling: { board: [{ topic: 'state', ops: ['read'] }] },
        },
      },
      timeout: '2s',
    },
    async (s) => {
      await s.spawn({ profile: 'peer', name: 'one', use: [board.only('read')], prompt: 'first' });
      await s.spawn({ profile: 'peer', name: 'two', use: [board], prompt: 'second' });
    },
  );
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.problem?.stage, 'bind');
  assert.equal(report.problem?.code, 'DENIED');
  assert.equal(report.inventory?.members.length, 2);
  assert.ok(report.inventory!.members.every((m) => m.released));
  assert.equal(dispatches, 0);
});

test('same name with different declarations fails the whole setup before either turn starts', async () => {
  const { startSwarm } = await import('@anyswarm/core');
  const { localProvider, scriptExecutor } = await import('@anyswarm/core/adapters');
  let turns = 0;
  const run = await startSwarm(
    {
      timeout: '5s',
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(() => {
            turns++;
          }),
        },
      },
    },
    async (s) => {
      await s.spawn({ name: 'first', profile: 'peer', prompt: null, use: [declaration()] });
      await s.spawn({ name: 'second', profile: 'peer', prompt: null, use: [declaration()] });
    },
  );
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.problem?.code, 'CONFLICT');
  assert.equal(report.inventory!.media.length, 1);
  assert.equal(report.inventory!.media[0].disconnected, true);
  assert.equal(turns, 0);
});

test('a wrapped Session executor still enforces its explicit empty tool list', async () => {
  const { startSwarm } = await import('@anyswarm/core');
  const { localProvider } = await import('@anyswarm/core/adapters');
  const { sessionProfile } = await import('@anyswarm/core/sessions');
  let exposed = 0;
  const original = sessionProfile({
    command: { command: 'fixture' },
    tools: [],
    settings: {
      backend: 'fixture',
      model: 'local',
      workspace: 'tools-only',
      effort: 'medium',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'fixture-only',
    },
    environment: {
      provider: localProvider(),
      async execute(_lease, _command, io) {
        exposed += JSON.parse(io.input).tools.length;
        return 'failed';
      },
      async stop() {
        return 'stopped';
      },
      async readFile() {
        throw Error('unused');
      },
    },
  });
  const wrapped = { ...original, executor: { ...original.executor } };
  const run = await startSwarm(
    { profiles: { reader: wrapped }, timeout: '2s', until: 'initial-turns' },
    async (s) => {
      await s.spawn({ name: 'reader', profile: 'reader', use: [declaration()], prompt: null });
    },
  );
  assert.equal((await run.result()).outcome, 'failed');
  assert.equal(exposed, 0);
});
