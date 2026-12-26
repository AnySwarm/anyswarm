import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchTool, localProvider, scriptExecutor, type Provider, type Script } from '../../src/adapters/index.js';
import {
  defineSwarm,
  type Agent,
  type Grant,
  type Medium,
  type Program,
  type SafetyEnvelope,
  type Setup,
} from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';
import type { Profile } from '../../src/run/options.js';

const limits: SafetyEnvelope = {
  maxMembers: 6,
  maxActivations: 16,
  maxConcurrent: 1,
  maxQueue: 8,
  maxSubscriptions: 4,
  maxRedeliveries: 1,
  deadlineMs: 5000,
  turnMs: 3000,
};
const id = (requestId: string) => ({ requestId });
const at = (requestId: string, ifVersion = 0) => ({ requestId, ifVersion });
const grant = (...ops: string[]): Grant[] => [{ topic: 'work', ops }];
const reader = grant('read', 'subscribe');
const writer = grant('read', 'append');
const listen = (medium: Medium) => ({ source: { medium, topic: 'work' }, after: 'now' as const });
const mount = (s: Setup) =>
  s.mount(
    'board',
    {
      adapter: 'm1.stream',
      ownership: 'owned',
      config: { topics: ['work', 'private'] },
    },
    id('board'),
  );

async function leader(s: Setup, board: Medium, name = 'lead', maxChildren = 1) {
  const member = await s.spawn({ name, profile: 'parent' }, id(name));
  await s.bind(member, board, writer, at(name + '-bind'));
  await s.delegate(
    {
      name,
      issuer: member,
      profile: 'child',
      maxChildren,
      allowInitialStart: true,
      childGrants: [{ name: 'view', medium: board, grants: grant('read') }],
    },
    id(name + '-delegate'),
  );
  return member;
}

// The assertions are run inside real activations. Propagate failures explicitly
// because an application can intentionally handle a failed activity and continue.
function scenario() {
  const done = Promise.withResolvers<void>();
  const profiles: Record<string, Profile> = {};
  const allocations: string[] = [];
  const releases: string[] = [];
  const base = localProvider();
  const provider: Provider = {
    ...base,
    async allocate(a, req, signal) {
      allocations.push(a.id);
      return base.allocate(a, req, signal);
    },
    async release(lease, req) {
      releases.push(lease.resourceKey);
      return base.release(lease, req);
    },
  };
  function register(name: string, script: Script, flags: Partial<Profile> = {}) {
    profiles[name] = {
      provider,
      executor: scriptExecutor(async (p, signal) => {
        try {
          await script(p, signal);
        } catch (error) {
          done.reject(error);
          throw error;
        }
      }),
      ...flags,
    };
  }
  async function run(program: Omit<Program<null>, 'name'>, overrides: Partial<SafetyEnvelope> = {}) {
    const host = createHost({ profiles });
    const handle = await host.start(
      defineSwarm<null>({ name: 'authority', ...program }),
      null,
      { ...limits, ...overrides },
      id('start'),
    );
    try {
      await Promise.race([
        done.promise,
        handle.result().then(report => {
          assert.fail('Run ended before test barrier: ' + report.outcome);
        }),
      ]);
    } finally {
      await handle.stop(id('shutdown'));
    }
    await handle.result();
    return handle;
  }
  return { register, run, done: done.resolve, profiles, allocations, releases, provider };
}

test('A01: JSON callers cannot become administrators, forge scopes or substitute a generation', async () => {
  const f = scenario();
  let board: Medium;
  const rejected: unknown[] = [];
  f.register('writer', async p => {
    const write = (m: Medium) => ({
      method: 'invoke',
      args: [m, 'append', { topic: 'work', data: 'hidden' }, id('write')],
    });
    for (const payload of [
      { ...write(board), caller: 'admin' },
      { method: 'mount', args: ['outside'] },
      { method: 'bind', args: [p.self, 'admin', 'all', at('auth')] },
      { method: 'spawn', args: ['admin', id('spawn')] },
      write({ ...board, run: 'another-run' }),
      write({ ...board, generation: board.generation + 1 }),
    ]) {
      const result = await dispatchTool(p, JSON.stringify(payload));
      assert.equal((result as { ok: boolean }).ok, false);
      rejected.push(result);
    }
    const read = await p.readTopic(listen(board).source, { after: 'beginning', limit: 1 }, id('check'));
    assert.equal(read.items.length, 0);
    f.done();
  });
  await f.run({
    async setup(s) {
      board = await mount(s);
      const a = await s.spawn({ name: 'actor', profile: 'writer' }, id('actor'));
      await s.bind(a, board, writer, at('rights'));
      await s.activate(a, null, id('initial'));
    },
  });
  assert.equal(rejected.length, 6);
  assert.equal(f.allocations.length, 1);
});

test('A02 A03: delegation is idempotent, scoped to a child, constrained to a preset, and never recursive', async () => {
  const f = scenario();
  let sibling: Agent;
  let board: Medium;
  let childRuns = 0;
  let childId = '';
  f.register(
    'child',
    async p => {
      childRuns++;
      assert.equal(p.self.id, childId);
      assert.equal('unrelated' in p.self, false);
      const [binding] = await p.bindings();
      assert.deepEqual(binding.grants, grant('read'));
      await assert.rejects(p.spawn('lead', id('nested')), { code: 'DENIED' });
      await assert.rejects(p.invoke(board, 'append', { topic: 'work', data: 'spoof' }, id('steal')), {
        code: 'DENIED',
      });
      f.done();
    },
    { delegable: true, ceiling: { board: grant('read') } },
  );
  f.register('parent', async p => {
    const child = await p.spawn('lead', id('assistant'));
    childId = child.id;
    assert.deepEqual(await p.spawn('lead', id('assistant')), child);
    for (const target of [p.self, sibling]) {
      await assert.rejects(p.bind(target, 'lead', 'view', at('invalid-' + target.id)), { code: 'DENIED' });
    }
    const forged = await dispatchTool(
      p,
      JSON.stringify({
        method: 'spawn',
        args: [{ profile: 'root', image: 'external' }, id('override')],
      }),
    );
    assert.equal((forged as { ok: boolean }).ok, false);
    await assert.rejects(p.bind(child, 'lead', 'write', at('escalate')), { code: 'DENIED' });
    await assert.rejects(p.startChild(child, 'lead', id('before-bind')), { code: 'DENIED' });
    const rights = await p.bind(child, 'lead', 'view', at('authorize'));
    assert.equal(rights.version, 1);
    assert.deepEqual(await p.bind(child, 'lead', 'view', at('authorize')), rights);
    const start = { ...child, unrelated: 'outside-medium' };
    const x = await p.startChild(start, 'lead', id('once'));
    assert.deepEqual(await p.startChild(start, 'lead', id('once')), x);
    await assert.rejects(p.startChild(child, 'lead', id('again')));
  });
  await f.run({
    async setup(s) {
      board = await mount(s);
      sibling = await s.spawn({ name: 'peer', profile: 'parent' }, id('peer'));
      await s.activate(await leader(s, board), null, id('initial'));
    },
  });
  assert.equal(childRuns, 1);
  assert.equal(f.allocations.length, 3);
  assert.deepEqual(f.releases.sort(), f.allocations.sort());
});

test('A04: concurrent creators reserve the final resident slot or cumulative rule allowance before allocation', async () => {
  for (const contenders of [2, 1]) {
    const f = scenario();
    const outcomes: string[] = [];
    const first = Promise.withResolvers<void>();
    let ready = 0;
    f.register('child', () => assert.fail('A reservation must never dispatch'), { delegable: true });
    f.register('parent', async p => {
      if (++ready === contenders) first.resolve();
      await first.promise;
      const settled = await Promise.allSettled(
        Array.from({ length: 3 - contenders }, (_, i) =>
          p.spawn(String((p.cause as { value: string }).value), id('claim-' + i)),
        ),
      );
      outcomes.push(...settled.map(r => (r.status === 'fulfilled' ? 'ok' : r.reason.code)));
      if (outcomes.length === 2) f.done();
    });
    await f.run(
      {
        async setup(s) {
          const board = await mount(s);
          for (let i = 0; i < contenders; i++) {
            const rule = 'r' + i;
            await s.activate(await leader(s, board, rule), rule, id('initial-' + i));
          }
        },
      },
      { maxConcurrent: 2, maxMembers: 3 },
    );
    assert.deepEqual(outcomes.sort(), ['FULL', 'ok']);
    assert.equal(f.allocations.length, contenders + 1);
  }
});

test('A05: versioned bindings reject a competing update and stale resurrection after revocation', async () => {
  const f = scenario();
  f.register('member', () => f.done());
  let outcomes: PromiseSettledResult<unknown>[] = [];
  await f.run({
    async setup(s) {
      const board = await mount(s);
      const a = await s.spawn({ name: 'A', profile: 'member' }, id('a'));
      outcomes = await Promise.allSettled([s.bind(a, board, reader, at('one')), s.bind(a, board, writer, at('two'))]);
      const revoked = await s.bind(a, board, [], at('withdraw', 1));
      assert.equal(revoked.version, 2);
      await assert.rejects(s.bind(a, board, reader, at('old-rights', 1)), { code: 'CONFLICT' });
      await s.activate(a, null, id('initial'));
    },
  });
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(r => r.status === 'rejected')?.reason.code, 'CONFLICT');
});

test('A06: revocation invalidates eligible work and active read proofs even after regrant', async () => {
  const f = scenario();
  const published = Promise.withResolvers<void>();
  const rearmed = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const withdrawn = Promise.withResolvers<void>();
  let b: Agent;
  let board: Medium;
  let current = '';
  const deliveries: string[] = [];
  f.register('producer', async p => {
    await p.invoke(board, 'append', { topic: 'work', data: 'old' }, id('old'));
    published.resolve();
    await rearmed.promise;
    await p.invoke(board, 'append', { topic: 'work', data: 'new' }, id('new'));
  });
  f.register('recipient', async p => {
    assert.equal(p.cause.kind, 'change');
    const wake = p.cause.wake;
    deliveries.push(wake.subscription.id);
    assert.equal(wake.subscription.id, current);
    const page = await p.changes(wake, { limit: 16 });
    assert.deepEqual(
      page.items.map(item => item.data),
      ['new'],
    );
    read.resolve();
    await withdrawn.promise;
    await assert.rejects(p.ack(wake.subscription, page.proof, id('late')), { code: 'DENIED' });
    f.done();
  });
  await f.run({
    async setup(s) {
      board = await mount(s);
      const a = await s.spawn({ name: 'A', profile: 'producer' }, id('a'));
      b = await s.spawn({ name: 'B', profile: 'recipient' }, id('b'));
      await s.bind(a, board, writer, at('author'));
      await s.bind(b, board, reader, at('recipient'));
      await s.wakeOn(b, listen(board), id('old-sub'));
      await s.activate(a, null, id('initial'));
    },
    async controller(c) {
      await published.promise;
      await c.bind(b, board, [], at('withdraw', 1));
      await c.bind(b, board, reader, at('restore', 2));
      current = (await c.wakeOn(b, listen(board), id('new-sub'))).id;
      rearmed.resolve();
      await read.promise;
      await c.bind(b, board, [], at('withdraw-again', 3));
      await c.bind(b, board, reader, at('restore-again', 4));
      withdrawn.resolve();
    },
  });
  assert.deepEqual(deliveries, [current]);
});

test('A08: retirement during child allocation accounts for late resources without dispatch', async () => {
  const f = scenario();
  const requested = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  let parent: Agent;
  let opened = 0;
  let denied = false;
  f.register('child', () => assert.fail('Late child ran'), {
    delegable: true,
    provider: {
      ...f.provider,
      async allocate(a, req, signal) {
        requested.resolve();
        await resume.promise;
        return f.provider.allocate(a, req, signal);
      },
    },
  });
  f.profiles.child.executor.open = async () => {
    opened++;
    return { instance: 'late', capabilities: [] };
  };
  f.register('parent', async p => {
    try {
      await p.spawn('lead', id('assistant'));
    } catch {
      denied = true;
    } finally {
      late.resolve();
    }
  });
  await f.run({
    async setup(s) {
      parent = await leader(s, await mount(s));
      await s.activate(parent, null, id('initial'));
    },
    async controller(c) {
      await requested.promise;
      await c.stop(parent, id('retire'));
      resume.resolve();
      await late.promise;
      f.done();
    },
  });
  assert.equal(denied, true);
  assert.equal(opened, 0);
  assert.equal(f.allocations.length, 2);
  assert.deepEqual(f.releases.sort(), f.allocations.sort());
});

test('A08: revoking the source grant cancels a pending delegated start', async () => {
  const f = scenario();
  const queued = Promise.withResolvers<void>();
  const revoked = Promise.withResolvers<void>();
  let parent: Agent;
  let board: Medium;
  let childStarted = false;
  f.register(
    'child',
    () => {
      childStarted = true;
    },
    { delegable: true },
  );
  f.register('parent', async p => {
    const child = await p.spawn('lead', id('worker'));
    await p.bind(child, 'lead', 'view', at('bind'));
    await p.startChild(child, 'lead', id('start-child'));
    queued.resolve();
    await revoked.promise;
    await assert.rejects(p.startChild(child, 'lead', id('restart')));
  });
  f.register('witness', () => f.done());
  await f.run({
    async setup(s) {
      board = await mount(s);
      parent = await leader(s, board);
      await s.activate(parent, null, id('initial'));
    },
    async controller(c) {
      await queued.promise;
      await c.bind(parent, board, [], at('withdraw', 1));
      const witness = await c.spawn({ name: 'witness', profile: 'witness' }, id('witness'));
      await c.activate(witness, null, id('drain'));
      revoked.resolve();
    },
  });
  assert.equal(childStarted, false);
});

test('A09: subscriptions require both rights and bounded capacity, including the JSON path', async () => {
  const f = scenario();
  const attempts: unknown[] = [];
  let board: Medium;
  const secret = 'private_payload_never_exported';
  f.register('member', async p => {
    const result = await dispatchTool(
      p,
      JSON.stringify({ method: 'wakeOnSelf', args: [listen(board), id('attempt')] }),
    );
    attempts.push(result);
    if (attempts.length === 3) f.done();
  });
  const handle = await f.run(
    {
      async setup(s) {
        board = await mount(s);
        await s.invoke(board, 'append', { topic: 'work', data: secret }, id('secret'));
        for (const op of ['read', 'subscribe', 'both']) {
          const a = await s.spawn({ name: op, profile: 'member' }, id(op));
          await s.bind(a, board, op === 'both' ? reader : grant(op), at('grant-' + op));
          await s.activate(a, null, id('start-' + op));
        }
        const holder = await s.spawn({ name: 'holder', profile: 'member' }, id('holder'));
        await s.bind(holder, board, reader, at('holder-rights'));
        await s.wakeOn(holder, listen(board), id('existing'));
      },
    },
    { maxSubscriptions: 1 },
  );
  assert.deepEqual(
    attempts.map(r => (r as { code: string }).code),
    ['DENIED', 'DENIED', 'FULL'],
  );
  assert.ok(!JSON.stringify(attempts).includes(secret));
  assert.ok(
    !Buffer.from(await handle.exportRecord())
      .toString()
      .includes(secret),
  );
});

test('A08: an active child loses its derived write authority before its next operation', async () => {
  const f = scenario();
  const active = Promise.withResolvers<void>();
  const revoked = Promise.withResolvers<void>();
  let parent: Agent;
  let board: Medium;
  f.register(
    'child',
    async p => {
      const input = { topic: 'work', data: 1 };
      await p.invoke(board, 'append', input, id('first-write'));
      active.resolve();
      await revoked.promise;
      // A replay must not reveal cached results after revocation either.
      for (const key of ['first-write', 'second-write']) {
        await assert.rejects(p.invoke(board, 'append', input, id(key)), { code: 'DENIED' });
      }
      f.done();
    },
    { delegable: true },
  );
  f.register('parent', async p => {
    const child = await p.spawn('collaborate', id('child'));
    await p.bind(child, 'collaborate', 'contribute', at('authorize'));
    await p.startChild(child, 'collaborate', id('start'));
  });
  await f.run({
    async setup(s) {
      board = await mount(s);
      parent = await s.spawn({ name: 'parent', profile: 'parent' }, id('parent'));
      await s.bind(parent, board, writer, at('author'));
      await s.delegate(
        {
          name: 'collaborate',
          issuer: parent,
          profile: 'child',
          maxChildren: 1,
          allowInitialStart: true,
          childGrants: [{ name: 'contribute', medium: board, grants: grant('append') }],
        },
        id('rule'),
      );
      await s.activate(parent, null, id('initial'));
    },
    async controller(c) {
      await active.promise;
      await c.bind(parent, board, [], at('withdraw', 1));
      revoked.resolve();
    },
  });
});
