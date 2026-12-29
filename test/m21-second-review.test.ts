import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as drain } from 'node:timers/promises';
import {
  createHost,
  defineMedium,
  startSwarm,
  type Delivery,
  type Member,
  type Swarm,
  type Turn,
} from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sessionProfile, type ExecutionEnvironment } from '@anyswarm/core/sessions';
import { AgenshSystem } from '../examples/swarm-program/expressiveness/reference/agensh/system.js';
import { RunClock } from '../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { EventInbox } from '../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import { NoticeBroker } from '../examples/swarm-program/expressiveness/reference/agensh/notices.js';

for (const mode of ['OK', 'FULL', 'UNKNOWN', 'async'] as const)
  test('simultaneous identical inputs only join a confirmed admission, reserve=' + mode, async () => {
    let member!: Member;
    let results!: PromiseSettledResult<Turn | null>[];
    let reserves = 0;
    let executions = 0;
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        executions++;
      }),
    };
    const h = await startSwarm(
      { profiles: { peer }, timeout: '3s' },
      {
        name: 'join',
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, e) {
          if (e.kind === 'settled') return s.finish(null);
          if (e.kind !== 'open') return;
          const delivery = s.delivery({
            id: 'mail',
            recipient: member,
            reserve() {
              reserves++;
              if (mode === 'async') return Promise.resolve();
              if (mode !== 'OK') throw Object.assign(Error(mode), { code: mode });
            },
            refused() {},
            settled() {},
          });
          const send = () => s.input(member, 'data', { key: 'v1', delivery, ifIdle: true });
          results = await Promise.allSettled([send(), send()]);
          if (mode !== 'OK') await s.finish(null);
        },
      },
    );
    const report = await h.result();
    assert.equal(reserves, 1);
    assert.equal(executions, mode === 'OK' ? 1 : 0);
    assert.equal((report.usage as { activations: number }).activations, executions);
    assert.deepEqual(
      results.map((x) => x.status),
      Array(2).fill(mode === 'OK' ? 'fulfilled' : 'rejected'),
    );
    if (mode === 'OK') {
      assert.ok(results[0].status === 'fulfilled' && results[1].status === 'fulfilled');
      assert.ok(results[0].value);
      assert.deepEqual(results[0].value, results[1].value);
    }
    if (mode === 'UNKNOWN' || mode === 'async') {
      assert.ok(results[0].status === 'rejected' && results[1].status === 'rejected');
      assert.deepEqual(
        results.map((x) => (x as PromiseRejectedResult).reason.code),
        ['UNKNOWN', 'UNKNOWN'],
      );
      assert.deepEqual(report.pendingDeliveries, [results[0].reason.operationId]);
      assert.ok(report.unresolved.includes(report.pendingDeliveries![0]));
    }
    assert.equal(report.resources, 'released');
  });

for (const effect of ['committed', 'not_committed'] as const)
  for (const late of ['reply', 'failure'] as const)
    test(
      'a late original submit ' + late + ' cannot downgrade a verified ' + effect + ' receipt',
      async () => {
        const reply = Promise.withResolvers<void>();
        const sent = Promise.withResolvers<string>();
        const done = Promise.withResolvers<string>();
        let submits = 0;
        let queries = 0;
        const judge = defineMedium({
          name: 'judge',
          attached: 'judge',
          tools: [],
          grants: [{ topic: 'data', ops: ['submit'] }],
          connect: () => ({
            manifest: { submit: { topic: 'data', effect: 'write' as const } },
            capabilities: [],
            queryAfterReply: true,
            async invoke(action) {
              submits++;
              sent.resolve(action.operationId);
              await reply.promise;
              if (late === 'failure') throw Error('lost original response');
              return { value: null, effect: 'unverified' as const };
            },
            async resolve(operationId) {
              queries++;
              return {
                operationId,
                state: effect === 'committed' ? ('confirmed' as const) : ('rejected' as const),
                effect,
                receiptRef: 'proof',
              };
            },
            async disconnect() {},
          }),
        });
        const writer = {
          provider: localProvider(),
          executor: scriptExecutor(async (p) => {
            const [{ medium }] = await p.bindings();
            try {
              await p.invoke(medium, 'submit', {}, { requestId: 'once' });
            } catch (error) {
              done.resolve((error as { code: string }).code);
            }
          }),
        };
        const h = await startSwarm(
          { profiles: { writer }, timeout: 4000, cleanupMs: 50, until: 'initial-turns' },
          async (s) => {
            await s.spawn({ name: 'writer', profile: 'writer', prompt: null, use: [judge] });
          },
        );
        const operationId = await sent.promise;
        await h.stop();
        const before = await h.reconcile();
        reply.resolve();
        assert.equal(before.operations![0].effect, effect);
        assert.equal(await done.promise, 'UNKNOWN');
        await drain();
        const after = await h.reconcile();
        const report = await h.result();
        assert.deepEqual([submits, queries], [1, 1]);
        assert.deepEqual(after.unresolved, []);
        assert.equal(after.resources, 'released');
        assert.equal((await h.lookup({ operationId })).effect, effect);
        assert.equal(report.operations![0].effect, effect);
        assert.equal(after.operations![0].effect, effect);
      },
    );

for (const [elapsed, secondCall] of [
  [29_999, false],
  [30_001, true],
  [30_001, false],
] as const)
  test(
    'a confirmed Agensh prompt consumes an expired notice after ' + elapsed + ' ms, secondCall=' + secondCall,
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'm21-second-lease-'));
      let time = 6000;
      let turn = 0;
      const identity = { slot: 'w', username: 'worker1', generation: 1 };
      const system = new AgenshSystem({
        directory,
        brief: 'task',
        slots: ['w'],
        now: () => time,
        staggerMs: 0,
        tickMs: 10,
        identities: {
          current: () => identity,
          config: { gitea: 'test', mattermost: 'test' },
          clock: new RunClock(0, 2_000_000),
        } as never,
      });
      const inbox = new EventInbox(':memory:');
      system.generations.set(identity.username, identity as never);
      system.inboxes.set(identity.username, inbox);
      const ready = Promise.withResolvers<void>();
      const frames: Array<{ prompt: boolean; reply?: boolean; inbox?: string }> = [];
      const base: ExecutionEnvironment = {
        provider: localProvider(),
        async execute(_lease, _command, io) {
          const ordinal = ++turn;
          const send = (frame: unknown) => io.onLine(JSON.stringify(frame));
          await send({ type: 'session', backend: 'controlled', sessionId: 'same', resumed: ordinal > 1 });
          if (ordinal === 1) {
            inbox.push({ id: 'n', kind: 'dm', text: 'notice-only' });
            inbox.push({ id: 'g', kind: 'post', text: 'group' });
            system.notices.enqueue(identity.username, {
              id: 'n',
              kind: 'direct-message',
              text: 'notice-only',
            });
          }
          const frame = (frames[ordinal] = {
            prompt: io.start!.prompt.includes('notice-only'),
          } as (typeof frames)[number]);
          if (ordinal === 2) inbox.push({ id: 'g2', kind: 'post', text: 'hello' });
          if (ordinal !== 2 || secondCall) {
            const call = 'reply-' + ordinal;
            const reply = await send({ type: 'call', id: call, name: 'board_snapshot', arguments: {} });
            frame.reply = reply!.includes('notice-only');
            if (ordinal === 1) time += elapsed;
            await send({ type: 'event', name: 'agensh.reply.emitted', data: { call } });
          }
          await send({ type: 'final', text: 'checkpoint' });
          frame.inbox = inbox.states()[0]?.state;
          if (ordinal === 3) ready.resolve();
          return 'settled';
        },
        async stop() {
          return 'stopped';
        },
        async readFile() {
          throw Error('unused');
        },
      };
      const profile = sessionProfile({
        environment: system.environment(base),
        command: { command: 'controlled' },
        settings: {
          backend: 'controlled',
          model: 'local',
          effort: 'medium',
          workspace: 'tools-only',
          baseUrl: 'http://127.0.0.1:1',
          apiKey: 'fixture',
        },
      });
      const { program } = system.program();
      const h = await createHost({ attached: system.attached(), profiles: { member: profile } }).start(
        program,
        null,
        {
          maxMembers: 1,
          maxConcurrent: 1,
          maxQueue: 1,
          maxActivations: 4,
          maxSubscriptions: 0,
          maxRedeliveries: 0,
          turnMs: 2000,
          deadlineMs: 4000,
        },
        { requestId: 'second-review' },
      );
      try {
        await Promise.race([ready.promise, h.result()]);
        assert.equal(frames[1].reply, true);
        assert.equal(frames[2].prompt, elapsed > 30_000);
        assert.equal(frames[2].inbox, 'sent');
        assert.equal(frames[3].reply, false);
        assert.equal(system.notices.state(identity.username, 'n'), 'shown');
      } finally {
        await h.stop({ requestId: 'cleanup' });
        await system.close();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

test('a reserve can synchronously join its input without authorizing a failed admission', async () => {
  for (const mode of ['success', 'FULL', 'refund-failed', 'returned-join'] as const) {
    let member!: Member;
    let nested!: Promise<Turn | null>;
    let reserves = 0;
    let executions = 0;
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        executions++;
      }),
    };
    const h = await startSwarm(
      { profiles: { peer }, timeout: '3s' },
      {
        name: mode,
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, event) {
          if (event.kind === 'settled') return s.finish(null);
          if (event.kind !== 'open') return;
          let token!: Delivery;
          const send = () => s.input(member, 'data', { key: 'v1', delivery: token, ifIdle: true });
          token = s.delivery({
            id: 'prefix',
            recipient: member,
            reserve() {
              reserves++;
              nested = send();
              if (mode === 'returned-join') return nested as never;
              if (mode !== 'success') throw Object.assign(Error('full'), { code: 'FULL' });
            },
            refused() {
              if (mode === 'refund-failed') throw Error('refund uncertain');
            },
            settled() {},
          });
          const first = send();
          const results = await Promise.allSettled([first, nested]);
          assert.equal(reserves, 1);
          if (mode === 'success') {
            assert.ok(results[0].status === 'fulfilled' && results[1].status === 'fulfilled');
            assert.deepEqual(results[0].value, results[1].value);
            await assert.rejects(s.input(member, 'changed', { key: 'v1', delivery: token }), {
              code: 'CONFLICT',
            });
          } else {
            assert.deepEqual(
              results.map((r) => r.status),
              ['rejected', 'rejected'],
            );
            const reason = (results[0] as PromiseRejectedResult).reason;
            assert.equal(reason.code, mode === 'FULL' ? 'FULL' : 'UNKNOWN');
            if (mode !== 'FULL') {
              await assert.rejects(send(), { code: 'UNKNOWN', operationId: reason.operationId });
            }
            await s.finish(null);
          }
        },
      },
    );
    const report = await h.result();
    assert.equal(executions, mode === 'success' ? 1 : 0);
    assert.equal(report.resources, 'released');
  }
});

test('rollback remains bounded for concurrent joins, then a confirmed rollback permits a fresh Turn', async () => {
  for (const undoFails of [false, true]) {
    let member!: Member;
    let swarm!: Swarm;
    let token!: Delivery;
    let reserves = 0;
    let executions = 0;
    let original!: Turn;
    const undoEntered = Promise.withResolvers<void>();
    const undoRelease = Promise.withResolvers<void>();
    const attemptsFinished = Promise.withResolvers<void>();
    const peer = {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        executions++;
      }),
    };
    const h = await startSwarm(
      { profiles: { peer }, timeout: '3s' },
      {
        name: 'rollback-join',
        async setup(s) {
          member = await s.spawn({ name: 'peer', profile: 'peer' });
        },
        async onEvent(s, event) {
          if (event.kind === 'settled') return s.finish(null);
          if (event.kind !== 'open') return;
          swarm = s;
          token = s.delivery({
            id: 'batch',
            recipient: member,
            reserve(turn) {
              reserves++;
              if (reserves === 1) {
                original = turn;
                throw Object.assign(Error('full'), { code: 'FULL' });
              }
            },
            async refused() {
              undoEntered.resolve();
              await undoRelease.promise;
              if (undoFails) throw Error('undo');
            },
            settled() {},
          });
          const send = () => s.input(member, 'data', { key: 'v1', delivery: token, ifIdle: true });
          const result = await Promise.allSettled([send(), send()]);
          assert.deepEqual(
            result.map((r) => r.status),
            ['rejected', 'rejected'],
          );
          attemptsFinished.resolve();
          if (undoFails) await s.finish(null);
          else {
            const next = await send();
            assert.ok(next);
            assert.notEqual(next.id, original.id);
          }
        },
      },
    );
    await undoEntered.promise;
    await assert.rejects(swarm.input(member, 'data', { key: 'v1', delivery: token, ifIdle: true }), {
      code: 'UNKNOWN',
      operationId: original.id,
    });
    assert.equal(swarm.idle(member), false);
    undoRelease.resolve();
    await attemptsFinished.promise;
    const report = await h.result();
    assert.equal(reserves, undoFails ? 1 : 2);
    assert.equal(executions, undoFails ? 0 : 1);
    if (undoFails) {
      assert.deepEqual(report.pendingDeliveries, [original.id]);
      assert.ok(report.unresolved.includes(original.id));
    } else {
      assert.deepEqual(report.unresolved, []);
      assert.equal(report.pendingDeliveries, undefined);
    }
  }
});

test('a prompt confirms only its expired notice IDs and an old lease cannot confirm a new one', () => {
  let now = 0;
  const broker = new NoticeBroker(':memory:', () => now);
  try {
    broker.enqueue('alice', { id: 'n', kind: 'direct-message', text: 'prompt message' });
    broker.enqueue('alice', { id: 'other', kind: 'direct-message', text: 'another message' });
    broker.enqueue('bob', { id: 'n', kind: 'direct-message', text: 'private to bob' });
    const old = broker.claim('alice')!;
    assert.equal(old.notices.length, 2);
    now = 30_001;
    broker.sentInPrompt('alice', ['n']);
    assert.equal(broker.state('alice', 'n'), 'shown');
    assert.equal(broker.state('alice', 'other'), 'leased');
    assert.equal(broker.state('bob', 'n'), 'pending');
    const newer = broker.claim('alice')!;
    assert.deepEqual(
      newer.notices.map((n) => n.id),
      ['other'],
    );
    assert.equal(broker.confirm('alice', old.token), false);
    assert.equal(broker.state('alice', 'other'), 'leased');
    assert.equal(broker.confirm('alice', newer.token), true);
    assert.equal(broker.state('alice', 'n'), 'shown');
    assert.equal(broker.state('alice', 'other'), 'shown');
  } finally {
    broker.close();
  }
});

test('a synchronous stop inside reserve cannot admit an input onto a detached member', async () => {
  let member!: Member;
  let stop!: Promise<unknown>;
  let original!: Turn;
  let executions = 0;
  const observed = Promise.withResolvers<PromiseSettledResult<Turn | null>[]>();
  const peer = {
    provider: localProvider(),
    executor: scriptExecutor(() => {
      executions++;
    }),
  };
  const h = await startSwarm(
    { profiles: { peer }, timeout: '3s' },
    {
      name: 'stop-in-reserve',
      async setup(s) {
        member = await s.spawn({ name: 'peer', profile: 'peer' });
      },
      async onEvent(s, event) {
        if (event.kind !== 'open') return;
        const delivery = s.delivery({
          id: 'prefix',
          recipient: member,
          reserve(turn) {
            original = turn;
            stop = h.stop();
          },
          refused() {
            assert.fail('stop is not a definite reservation rollback');
          },
          settled() {
            assert.fail('no turn can run');
          },
        });
        const send = () => s.input(member, 'data', { key: 'v1', delivery });
        observed.resolve(await Promise.allSettled([send(), send()]));
      },
    },
  );
  const results = await observed.promise;
  await stop;
  assert.equal(executions, 0);
  assert.deepEqual(
    results.map((row) => row.status),
    ['rejected', 'rejected'],
  );
  assert.ok(results[0].status === 'rejected' && results[1].status === 'rejected');
  assert.equal(results[0].reason.code, 'UNKNOWN');
  assert.equal(results[0].reason.operationId, original.id);
  assert.equal(results[1].reason.code, 'CLOSING');
  const report = await h.reconcile();
  assert.equal(report.outcome, 'cancelled');
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.pendingDeliveries, [original.id]);
  assert.ok(report.unresolved.includes(original.id));
  const record = JSON.parse(new TextDecoder().decode(await h.exportRecord()));
  assert.equal(
    record.facts.some(
      (f: { kind: string; subject?: { id: string } }) =>
        f.kind === 'activation.queued' && f.subject?.id === original.id,
    ),
    false,
  );
});
