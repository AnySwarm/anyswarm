import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type {
  Activation,
  Agent,
  AgentPort,
  Cause,
  Cursor,
  Json,
  Page,
  SafetyEnvelope,
  Topic,
} from '../../src/contracts/sdk.js';
import type { Executor } from '../../src/contracts/ports.js';
import { createHost } from '../../src/run/index.js';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { Scheduler } from '../../src/core/activations/index.js';
import { Media } from '../../src/media/index.js';

const run = { kind: 'run', id: 'test', run: 'test', generation: 1 } as const;
const topic = (name: string, id = 'board'): Topic => ({
  medium: { kind: 'medium', id, run: run.id, generation: 1 },
  topic: name,
});
const work = topic('work'),
  other = topic('other');
const [a, b, c, d]: Agent[] = ['A', 'B', 'C', 'D'].map(id => ({ kind: 'agent', id, run: run.id, generation: 1 }));
type Attempt = { actor: Agent; ref: Activation; cause: Cause };

function fixture(t: TestContext, override: Partial<SafetyEnvelope> = {}, retention = 256) {
  const media = new Media({ runId: run.id, retention });
  for (const id of ['board', 'second']) {
    media.mount(topic('work', id).medium, {
      adapter: 'm1.stream',
      ownership: 'owned',
      config: { topics: ['work', 'other'] },
    });
  }
  const log: Attempt[] = [];
  const errors: unknown[] = [];
  const live = new Set<string>();
  const revoked = new Set<string>();
  const failed = new Set<string>();
  const counts = { expired: 0, interrupts: 0, peak: 0, quiet: 0, polls: 0 };
  const hooks = {
    execute: async (_attempt: Attempt): Promise<'accepted' | 'unknown'> => 'accepted',
    beforeSettle: () => {},
    syncFinish: false,
  };
  const executor: Executor = {
    async dispatch(ref, actor, cause, _port, signal, onSettled) {
      const turn = { actor, ref, cause };
      log.push(turn);
      try {
        assert.ok(!live.has(actor.id), 'same member cannot overlap');
        live.add(actor.id);
        counts.peak = Math.max(live.size, counts.peak);
        if (hooks.syncFinish) {
          live.delete(actor.id);
          onSettled!('settled');
          assert.ok(signal.aborted);
          onSettled!('failed');
          return 'accepted';
        }
        const reply = await hooks.execute(turn);
        if (reply === 'accepted') live.delete(actor.id);
        return reply;
      } catch (error) {
        errors.push(error);
        live.delete(actor.id);
        return 'rejected';
      }
    },
    async status(ref) {
      counts.polls++;
      if (live.has(log.find(turn => turn.ref === ref)!.actor.id)) return 'unknown';
      hooks.beforeSettle();
      return failed.has(ref.id) ? 'failed' : 'settled';
    },
    async interrupt() {
      counts.interrupts++;
      return 'unknown';
    },
    async open() {
      throw Error('Unexpected open');
    },
    async stop() {
      throw Error('Unexpected stop');
    },
  };
  const limits = {
    maxMembers: 4,
    maxConcurrent: 1,
    maxActivations: 20,
    maxQueue: 4,
    maxSubscriptions: 8,
    maxRedeliveries: 2,
    deadlineMs: 60_000,
    turnMs: 10_000,
    ...override,
  };
  const scheduler = new Scheduler({
    run,
    limits,
    executor: () => executor,
    current: () => true,
    emit() {},
    version: actor => (revoked.has(actor.id) ? undefined : 1),
    position: media.position.bind(media),
    page: media.page.bind(media),
    expired: () => {
      counts.expired++;
      scheduler.close();
    },
    quiescent: () => counts.quiet++,
    // The executor probe calls the scheduler with the actual actor and received window.
    port: (self, activation, cause) => ({ self, activation, cause }) as AgentPort,
  });
  t.after(() => {
    scheduler.close();
    media.close();
    if (errors.length) throw errors[0];
  });
  function changes(turn: Attempt, limit = 16) {
    const { actor, ref, cause } = turn;
    if (cause.kind !== 'change') throw Error('Expected wake');
    return scheduler.changes(actor, ref, cause.wake, limit);
  }
  function ack(turn: Attempt, page: Page) {
    const { actor, ref, cause } = turn;
    if (cause.kind !== 'change') throw Error('Expected wake');
    scheduler.ack(actor, ref, cause.wake.subscription, page.proof);
  }
  function append(data: Json, source = work, key: string = randomUUID()) {
    const { medium, topic } = source;
    return media.invoke(
      {
        medium,
        input: { topic, data },
        grantVersion: 1,
        generation: 1,
        subject: 'test',
        operationId: randomUUID(),
        attemptId: randomUUID(),
        op: 'append',
        signal: new AbortController().signal,
      },
      key,
      () => {},
    );
  }
  function subscribe(actor: Agent, source = work) {
    return scheduler.wakeOn(actor, { source, after: 'beginning' });
  }
  function input(actor: Agent, value: Json = null) {
    return scheduler.activate(actor, { kind: 'input', value });
  }
  const reads: [string, Json[]][] = [];
  function consume(turn: Attempt, limit?: number) {
    const page = changes(turn, limit);
    reads.push([turn.actor.id, page.items.map(item => item.data)]);
    ack(turn, page);
  }
  hooks.execute = async turn => {
    consume(turn);
    return 'accepted';
  };
  return {
    scheduler,
    log,
    live,
    hooks,
    counts,
    revoked,
    failed,
    append,
    input,
    subscribe,
    changes,
    ack,
    media,
    consume,
    reads,
  };
}

test('W01: now and beginning have independent exclusive cursors', async t => {
  const f = fixture(t);
  await f.append(0);
  f.scheduler.wakeOn(a, { source: work, after: 'now' });
  f.subscribe(b);
  await f.append(1);
  f.scheduler.open();
  await setImmediate();
  assert.deepEqual(f.reads, [
    ['A', [1]],
    ['B', [0, 1]],
  ]);
});

test('W01: wake references carry only authenticated identity fields', async t => {
  const f = fixture(t);
  const extra = { unrelated: 'not-for-the-recipient' };
  const source = { ...work, medium: { ...work.medium, ...extra }, ...extra };
  f.subscribe({ ...a, ...extra }, source);
  await f.append('data');
  f.scheduler.open();
  await setImmediate();
  assert.deepEqual(f.log[0].actor, a);
  const cause = f.log[0].cause;
  assert.ok(cause.kind === 'change');
  assert.deepEqual(cause.wake.source, work);
});

test('W02: reconcile a missed registration edge and lost commit notifications', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  f.subscribe(a);
  await f.append(1);
  f.scheduler.open();
  await setImmediate();
  await f.append(2);
  await setImmediate();
  assert.equal(f.log.length, 1);
  t.mock.timers.tick(100);
  await setImmediate();
  assert.deepEqual(f.reads, [
    ['A', [1]],
    ['A', [2]],
  ]);
});

test('W03: merge 100 notifications into a single pending reason and seven page turns', async t => {
  const f = fixture(t);
  f.subscribe(a);
  for (let i = 0; i < 100; i++) {
    await f.append(i);
    f.scheduler.refresh();
  }
  f.scheduler.open();
  assert.equal(f.scheduler.state().queued, 1);
  await setImmediate();
  assert.equal(f.log.length, 7);
  assert.deepEqual(
    f.reads.flatMap(([, values]) => values),
    Array.from({ length: 100 }, (_, i) => i),
  );
});

test('W04: new writes on both sides of ack and during settle remain eligible', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t, { maxConcurrent: 3 });
  f.subscribe(a);
  await f.append(1);
  f.hooks.execute = async turn => {
    const page = f.changes(turn);
    f.reads.push(['A', page.items.map(item => item.data)]);
    if (f.log.length === 1) {
      await f.append(2);
      f.scheduler.refresh();
      f.ack(turn, page);
      await f.append(3);
      f.hooks.beforeSettle = () => {
        void f.append(4);
        f.hooks.beforeSettle = () => {};
      };
    } else {
      f.ack(turn, page);
      // No notification or periodic tick. Only the settle-time recheck sees this edge.
      if (f.log.length === 2)
        f.hooks.beforeSettle = () => {
          void f.append(5);
          f.hooks.beforeSettle = () => {};
        };
    }
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.deepEqual(f.reads, [
    ['A', [1]],
    ['A', [2, 3, 4]],
    ['A', [5]],
  ]);
  assert.equal(f.counts.peak, 1);
});

test('W05: redelivery after a failed turn reuses the original managed write receipt', async t => {
  const f = fixture(t);
  f.subscribe(a);
  await f.append('input');
  f.hooks.execute = async turn => {
    const page = f.changes(turn);
    await f.append('output', other, page.items[0].id);
    if (f.log.length === 1) f.failed.add(turn.ref.id);
    else f.ack(turn, page);
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.equal(f.media.head(other), 1);
  assert.equal(f.log.length, 2);
  assert.equal(f.scheduler.state().failedActivations, 1);
});

test('W06: lack of progress exhausts precisely two redeliveries', async t => {
  const f = fixture(t);
  f.subscribe(a);
  await f.append(1);
  f.hooks.execute = async () => 'accepted';
  f.scheduler.open();
  await setImmediate();
  f.scheduler.refresh();
  await setImmediate();
  assert.equal(f.log.length, 3);
  assert.equal(f.scheduler.state().subscriptions[0].status, 'blocked');
});

test('W07: read proofs bind the actual prefix, subject, activation and issued window', async t => {
  const f = fixture(t);
  f.subscribe(a);
  await f.append(1);
  await f.append(2);
  let old: Page | undefined;
  f.hooks.execute = async turn => {
    const page = f.changes(turn, 1);
    const denied = { code: 'DENIED' };
    assert.throws(() => f.ack({ ...turn, actor: b }, page), denied);
    assert.throws(() => f.ack(turn, { ...page, proof: page.through }), denied);
    if (old) assert.throws(() => f.ack(turn, old!), denied);
    if (turn.cause.kind === 'change') {
      const forged = { ...turn.cause.wake, through: 'invented' as Cursor };
      assert.throws(() => f.scheduler.changes(a, turn.ref, forged, 1), denied);
    }
    f.ack(turn, page);
    f.ack(turn, page);
    old = page;
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.equal(f.log.length, 2);
  assert.equal(f.scheduler.state().subscriptions[0].acked, f.media.position(work, 'now').through);
});

test('W08: retention loss is explicit and cursors cannot cross topics', async t => {
  const f = fixture(t, {}, 1);
  f.subscribe(a);
  await f.append(1);
  await f.append(2);
  assert.throws(() => f.subscribe(b), { code: 'GAP' });
  const after = f.media.position(other, 'now').after;
  assert.throws(() => f.scheduler.wakeOn(b, { source: work, after }), { code: 'INVALID' });
  f.scheduler.open();
  await setImmediate();
  assert.equal(f.scheduler.state().subscriptions[0].status, 'gap');
  assert.equal(f.log.length, 0);
});

test('W09: independent progress, revocation and distinct media with same topic', async t => {
  const f = fixture(t);
  for (const actor of [a, b, c]) f.subscribe(actor);
  f.subscribe(d, topic('work', 'second'));
  await f.append('main');
  f.hooks.execute = async turn => {
    if (turn.actor.id !== b.id) f.consume(turn);
    return 'accepted';
  };
  f.scheduler.open();
  f.revoked.add(c.id);
  await setImmediate();
  assert.deepEqual(
    f.log.map(turn => turn.actor.id),
    ['A', 'B', 'B', 'B'],
  );
  f.revoked.clear();
  await f.append('second', topic('work', 'second'));
  f.scheduler.refresh();
  await setImmediate();
  assert.deepEqual(f.reads, [
    ['A', ['main']],
    ['D', ['second']],
  ]);
});

test('W09: invalidated delegation cancels the original queued start despite unrelated active grants', async t => {
  const f = fixture(t);
  let version = 1;
  f.scheduler.activate(a, { kind: 'start', value: null }, () => version === 1);
  f.hooks.execute = async () => 'accepted';
  f.input(a, 'independent');
  f.scheduler.open();
  version = 2;
  await setImmediate();
  assert.deepEqual(
    f.log.map(turn => turn.cause),
    [{ kind: 'input', value: 'independent' }],
  );
});

test('W10: overflowing explicit requests fail while unmaterialized cursors rotate', async t => {
  const f = fixture(t, { maxQueue: 1 });
  for (const actor of [a, b, c]) f.subscribe(actor);
  await f.append(1);
  f.scheduler.open();
  assert.throws(() => f.input(d), { code: 'FULL' });
  assert.equal(f.scheduler.state().queued, 1);
  await setImmediate();
  assert.deepEqual(
    f.log.map(turn => turn.actor.id),
    ['A', 'B', 'C'],
  );
  assert.equal(f.scheduler.state().queued, 0);
});

test('W11: a single permit is released while waiting, even across quiescence', async t => {
  const f = fixture(t);
  f.input(a);
  f.hooks.execute = async turn => {
    if (turn.cause.kind === 'change') f.consume(turn);
    else if (turn.actor.id === 'A') f.subscribe(turn.actor);
    else {
      f.subscribe(b, other);
      await f.append('B');
      f.scheduler.refresh();
    }
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.equal(f.counts.quiet, 1);
  assert.equal(f.live.size, 0);
  assert.equal(f.scheduler.state().queued, 0);
  f.input(b);
  await setImmediate();
  assert.deepEqual(
    f.log.map(turn => turn.actor.id),
    ['A', 'B', 'A'],
  );
  assert.deepEqual(f.log[0].actor, f.log[2].actor);
  assert.equal(f.counts.peak, 1);
  assert.equal(f.counts.quiet, 2);
  f.scheduler.refresh();
  await setImmediate();
  assert.equal(f.log.length, 3);
});

test('W12: every four grants cover all continuously eligible members; cancelled input vanishes', async t => {
  const f = fixture(t, { maxActivations: 40, maxQueue: 6 });
  const retired = f.input(a, 'remove');
  await f.scheduler.stop(retired);
  for (const agent of [a, b, c, d]) f.input(agent);
  f.hooks.execute = async turn => {
    f.input(turn.actor);
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.equal(f.log.length, 40);
  for (let i = 0; i <= 36; i++) {
    assert.equal(new Set(f.log.slice(i, i + 4).map(t => t.actor.id)).size, 4);
  }
  assert.ok(!f.log.some(t => t.cause.kind === 'input' && t.cause.value === 'remove'));
});

test('W12: immediate self-requeue gives pending host controls an event-loop turn', async t => {
  const f = fixture(t, { maxActivations: 512 });
  f.input(a);
  f.hooks.execute = async turn => {
    f.input(turn.actor);
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  f.scheduler.close();
  assert.ok(f.log.length > 0 && f.log.length < 512);
  assert.equal(f.counts.expired, 0);
});

test('W13: repeated receipt lookups do not consume the final activation', async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const entries: Json[] = [];
  const host = createHost({
    profiles: {
      worker: {
        provider: localProvider(),
        executor: scriptExecutor(async port => {
          if (port.cause.kind !== 'start') return;
          entries.push(port.cause.value);
          started.resolve();
          await resume.promise;
        }),
      },
    },
  });
  const handle = await host.start(
    {
      name: 'limit',
      async setup(env) {
        const actor = await env.spawn({ name: 'A', profile: 'worker' }, { requestId: 'new' });
        for (const value of [1, 2, 3]) await env.activate(actor, value, { requestId: 'initial-' + value });
      },
    },
    null,
    {
      maxMembers: 1,
      maxConcurrent: 1,
      maxQueue: 3,
      maxActivations: 2,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
      deadlineMs: 5000,
      turnMs: 3000,
    },
    { requestId: 'start' },
  );
  await started.promise;
  try {
    for (const requestId of ['initial-1', 'initial-2']) {
      const receipt = await handle.lookup({ requestId });
      assert.equal(receipt.target?.kind, 'activation');
      assert.deepEqual(await handle.lookup({ requestId }), receipt);
    }
  } finally {
    resume.resolve();
  }
  const report = await handle.result();
  assert.equal(report.outcome, 'expired');
  assert.deepEqual(report.result, { reason: 'maxActivations' });
  assert.deepEqual(entries, [1, 2]);
});

test('W14: uncertain execution retains its permit beyond timeout and interrupt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { turnMs: 100 });
  f.input(a);
  f.input(b);
  f.hooks.execute = async () => 'unknown';
  f.scheduler.open();
  await setImmediate();
  t.mock.timers.tick(100);
  await setImmediate();
  assert.equal(f.counts.interrupts, 1);
  assert.ok(f.live.has(a.id));
  assert.deepEqual(f.scheduler.state().unknown, [f.log[0].ref.id]);
  assert.equal(await f.scheduler.stop(b), true);
  assert.equal(f.log.length, 1);
  f.scheduler.confirmedStopped(a);
  assert.equal(f.scheduler.state().running, 0);
});

test('W14: a synchronous terminal notification revokes the port exactly once and cancels the timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { turnMs: 100 });
  f.hooks.syncFinish = true;
  f.input(a);
  f.input(b);
  f.scheduler.open();
  await setImmediate();
  t.mock.timers.tick(100);
  await setImmediate();
  assert.equal(f.log.length, 2);
  assert.equal(f.counts.polls, 0);
  assert.equal(f.counts.interrupts, 0);
  assert.equal(f.scheduler.state().failedActivations, 0);
  assert.equal(f.scheduler.state().running, 0);
});

test('W15: input FIFO and competing topics rotate inside the per-member ring', async t => {
  const f = fixture(t, { maxActivations: 12, maxQueue: 12 });
  f.subscribe(a);
  f.subscribe(a, other);
  for (let i = 0; i < 4; i++) {
    await f.append(i);
    await f.append(i, other);
    f.input(a, i);
    f.input(b, i);
  }
  f.hooks.execute = async turn => {
    if (turn.cause.kind === 'change') f.consume(turn, 1);
    if (turn.actor.id === 'B') f.input(b);
    return 'accepted';
  };
  f.scheduler.open();
  await setImmediate();
  assert.deepEqual(f.log.map(turn => turn.actor.id).join(''), 'ABABABABABAB');
  assert.deepEqual(
    f.log
      .filter(t => t.actor.id === 'A')
      .map(({ cause }) => (cause.kind === 'change' ? cause.wake.source.topic : cause.value)),
    [0, 'work', 'other', 1, 'work', 'other'],
  );
});
