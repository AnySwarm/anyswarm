import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { Action, AttachedMedium, ManagedDefinition, ManagedWrite } from '../../src/contracts/ports.js';
import type { Json, Medium, MediumSpec } from '../../src/contracts/sdk.js';
import { createHost } from '../../src/run/index.js';
import { Media, type MediaOptions } from '../../src/media/index.js';

const medium: Medium = { kind: 'medium', id: 'board', generation: 1, run: 'one' };
const work = { medium, topic: 'work' };
const stream: MediumSpec = { adapter: 'm1.stream', config: { topics: ['work', 'other'] }, ownership: 'owned' };
const allow = () => {};
function command(input: Json, op = 'append', subject = 'A'): Action {
  return {
    medium,
    input,
    op,
    subject,
    generation: 1,
    grantVersion: 1,
    operationId: randomUUID(),
    attemptId: randomUUID(),
    signal: new AbortController().signal,
  };
}

function fixture(t: TestContext, options: Partial<MediaOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'anyswarm-media-'));
  const path = join(dir, 'run.sqlite');
  const open = () => new Media({ runId: medium.run, path, ...options });
  const media = open();
  // An independent connection checks actual storage, including changes beyond the API's view.
  const probe = new DatabaseSync(path);
  t.after(() => {
    probe.close();
    media.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const counts = () =>
    ['media_values', 'media_changes', 'media_receipts'].map(
      table => probe.prepare('SELECT count(*) AS n FROM ' + table).get()?.n,
    );
  return { media, open, probe, path, counts };
}

const winner: ManagedDefinition = {
  manifest: { claim: { topic: 'work', effect: 'write' } },
  run(tx, c) {
    if (tx.get('owner') !== undefined) throw Error('CONFLICT');
    const result = { owner: c.subject };
    tx.put('owner', result);
    tx.append('work', result);
    return result;
  },
};

test('M01: a lost reply and ten retries cannot duplicate a committed write or its notification', async t => {
  const notifications: string[] = [];
  const { media, counts } = fixture(t, {
    onCommit(_source, change) {
      notifications.push(change.changeId);
      throw Error('reply interrupted after commit');
    },
  });
  media.mount(medium, stream);
  const first = command({ topic: 'work', data: 'first' });
  await assert.rejects(media.invoke(first, 'same', allow));
  const retries = await Promise.all(
    Array.from({ length: 10 }, () => media.invoke(command({ data: 'first', topic: 'work' }), 'same', allow)),
  );
  for (const receipt of retries) {
    assert.equal(receipt.operationId, first.operationId);
    assert.deepEqual(receipt, retries[0]);
  }
  assert.equal(notifications.length, 1);
  assert.equal(media.lookup({ operationId: first.operationId })?.version, retries[0].version);
  assert.deepEqual(counts(), [0, 1, 1]);
  await assert.rejects(media.invoke(command({ topic: 'other', data: 'first' }), 'same', allow), { code: 'CONFLICT' });
  await assert.rejects(
    media.invoke(first, 'same', () => {
      throw Error('revoked');
    }),
    /revoked/,
  );
  assert.deepEqual(counts(), [0, 1, 1]);
});

test('M02: fault after each SQL insertion rolls back state, change and receipt together', async t => {
  const { media, probe, counts, open } = fixture(t, { managed: { winner } });
  media.mount(medium, { ...stream, adapter: 'winner' });
  for (const table of ['media_values', 'media_changes', 'media_receipts']) {
    probe.exec(`CREATE TRIGGER interrupt AFTER INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
    await assert.rejects(media.invoke(command({}, 'claim'), 'claim', allow), /injected/);
    probe.exec('DROP TRIGGER interrupt');
    assert.deepEqual(counts(), [0, 0, 0]);
    const review = open();
    try {
      assert.equal(review.lookup({ requestId: 'claim' }), undefined);
    } finally {
      review.close();
    }
  }
  await media.invoke(command({}, 'claim'), 'claim', allow);
  assert.deepEqual(counts(), [1, 1, 1]);
});

test('M03: committed receipts remain queryable by original identity without remount or a second invocation', async t => {
  const { media, open, counts, path } = fixture(t);
  media.mount(medium, stream);
  const c = command({ topic: 'work', data: 'ok' });
  await media.invoke(c, 'previous', allow);
  media.close();
  const review = open();
  try {
    const result = review.lookup({ requestId: 'previous' }, 'A', 1);
    assert.equal(result?.operationId, c.operationId);
    assert.equal(result?.effect, 'committed');
    assert.deepEqual(review.lookup({ operationId: c.operationId }), result);
    assert.equal(review.lookup({ operationId: c.operationId }, 'B', 1), undefined);
    assert.equal(review.lookup({ requestId: 'previous' }, 'A', 2), undefined);
    assert.throws(() => new Media({ runId: 'another', path }), { code: 'CONFLICT' });
    assert.deepEqual(counts(), [0, 1, 1]);
  } finally {
    review.close();
  }
});

test('M04: competing subjects cannot both acquire a single managed claim', async t => {
  const { media, counts, probe } = fixture(t, { managed: { winner } });
  media.mount(medium, { ...stream, adapter: 'winner', requires: ['conditionalWrite'] });
  const [a, b] = await Promise.allSettled(
    ['A', 'B'].map(subject => media.invoke(command({}, 'claim', subject), 'mine', allow)),
  );
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'rejected');
  assert.equal(b.reason.code, 'CONFLICT');
  assert.equal(probe.prepare('SELECT body FROM media_values').get()?.body, '{"owner":"A"}');
  assert.deepEqual(counts(), [1, 1, 1]);
});

test('M05: losing a remote write reply leaves a durable unknown and cannot enable ordered changes', async t => {
  let sends = 0;
  let disconnects = 0;
  const remote: AttachedMedium = {
    manifest: { send: { effect: 'write', topic: 'work' } },
    capabilities: ['orderedChanges', 'commitFence'],
    async invoke() {
      sends++;
      throw Error('response lost');
    },
    async disconnect() {
      disconnects++;
    },
  };
  const { media, open } = fixture(t, { attached: { remote: () => remote } });
  const spec: MediumSpec = { adapter: 'remote', config: {}, ownership: 'attached' };
  assert.throws(() => media.mount(medium, { ...spec, requires: ['orderedChanges'] }), { code: 'UNSUPPORTED' });
  media.mount(medium, spec);
  assert.throws(() => media.position(work, 'now'), { code: 'UNSUPPORTED' });
  const c = command({}, 'send');
  await assert.rejects(media.invoke(c, 'send', allow), { code: 'UNKNOWN', operationId: c.operationId });
  await media.stop(medium);
  await media.stop(medium);
  assert.equal(disconnects, 1);
  media.close();
  const review = open();
  try {
    review.mount(medium, spec);
    assert.equal(review.lookup({ requestId: 'send' })?.state, 'unknown');
    await assert.rejects(review.invoke(command({}, 'send'), 'send', allow), {
      code: 'UNKNOWN',
      operationId: c.operationId,
    });
    assert.equal(sends, 1);
  } finally {
    review.close();
  }
});

test('M06: topic isolation, read-only transactions, escaped handles, oversized writes and pages', async t => {
  let escaped: ManagedWrite | undefined;
  const restricted: ManagedDefinition = {
    manifest: { mutate: { effect: 'write', topic: 'work' }, inspect: { effect: 'read', topic: 'work' } },
    run(tx, c) {
      escaped = tx;
      if (c.op === 'inspect') tx.put('secret', 1);
      else tx.append('other', 1);
      return null;
    },
  };
  const { media, counts } = fixture(t, { managed: { restricted } });
  const other = { ...medium, id: 'guard' };
  media.mount(other, { ...stream, adapter: 'restricted' });
  media.mount(medium, stream);
  for (const op of ['inspect', 'mutate']) {
    await assert.rejects(media.invoke({ ...command({}, op), medium: other }, op, allow), { code: 'DENIED' });
    assert.throws(() => escaped!.put('late', 1), { code: 'CLOSING' });
  }
  await assert.rejects(media.invoke(command({ topic: 'work', data: 'A'.repeat(65536) }), 'huge', allow), {
    code: 'FULL',
  });
  await assert.rejects(media.invoke(command({ topic: 'secret' }, 'read'), 'secret', allow), { code: 'DENIED' });
  assert.throws(() => media.readTopic(work, { after: 'now', limit: 17 }), { code: 'INVALID' });
  assert.deepEqual(counts(), [0, 0, 0]);
  for (const request of ['one', 'two'])
    await media.invoke(command({ topic: 'work', data: 'A'.repeat(40000) }), request, allow);
  const page = media.readTopic(work, { after: 'beginning', limit: 16 });
  assert.equal(page.hasMore, true);
  assert.equal(page.items.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 65536);
  assert.equal(media.readTopic(work, { after: page.through, limit: 16 }).items.length, 1);
});

test('W08: retained windows reject foreign, forged and truncated positions, including after registration', async t => {
  const { media } = fixture(t, { retention: 2 });
  media.mount(medium, stream);
  const first = media.position(work, 'now');
  const foreign = media.position({ medium, topic: 'other' }, 'now');
  assert.throws(() => media.position(work, foreign.after), { code: 'INVALID' });
  assert.throws(() => media.position(work, media.cursor(work, 300)), { code: 'INVALID' });
  for (let i = 0; i < 3; i++) await media.invoke(command({ topic: 'work', data: i }), 'v' + i, allow);
  assert.throws(() => media.position(work, 'beginning'), { code: 'GAP' });
  assert.throws(() => media.page(work, first.after, media.cursor(work, 3), 1), { code: 'GAP' });
  const page = media.readTopic(work, { after: media.cursor(work, 1), limit: 16 });
  assert.deepEqual(
    page.items.map(c => c.data),
    [1, 2],
  );
  assert.equal(page.hasMore, false);
});

test('A07: a managed implementation cannot skip final authorization by omitting checkAuthorityAtCommit', async t => {
  let version = 1;
  let withdraw = true;
  const { media, counts } = fixture(t, {
    managed: {
      fenced: {
        manifest: winner.manifest,
        run(tx, c) {
          const result = winner.run(tx, c);
          if (withdraw) version++;
          return result;
        },
      },
    },
  });
  media.mount(medium, { ...stream, adapter: 'fenced' });
  const c = command({}, 'claim');
  const guard = () => {
    if (c.grantVersion !== version) throw Object.assign(Error(), { code: 'DENIED' });
  };
  await assert.rejects(media.invoke(c, 'prior', guard), { code: 'DENIED' });
  assert.deepEqual(counts(), [0, 0, 0]);
  withdraw = false;
  c.grantVersion = version;
  await media.invoke(c, 'commit', guard);
  version++;
  assert.equal(media.lookup({ requestId: 'commit' })?.effect, 'committed');
  assert.deepEqual(counts(), [1, 1, 1]);
});

test('M03 M05: release preserves scoped receipt metadata and unresolved remote effects stay unknown', async () => {
  const pending = Promise.withResolvers<{ value: string; effect: 'committed' }>();
  const media = new Media({
    runId: medium.run,
    attached: {
      remote: {
        capabilities: [],
        manifest: { send: { topic: 'work', effect: 'write' } },
        invoke: () => pending.promise,
        async disconnect() {},
      },
    },
  });
  const remote = { ...medium, id: 'remote' };
  media.mount(medium, stream);
  media.mount(remote, { adapter: 'remote', ownership: 'attached', config: {} });
  const c = command({ topic: 'work', data: 'private body' });
  await media.invoke(c, 'write', allow);
  const read = command({ topic: 'work' }, 'read');
  await media.invoke(read, 'read', allow);
  const before = media.lookup({ requestId: 'read' }, 'A', 1);
  const issued = { ...command({}, 'send', 'B'), medium: remote };
  const late = media.invoke(issued, 'send', allow);
  await media.stop(remote);
  media.close();
  assert.deepEqual(media.lookup({ requestId: 'read' }, 'A', 1), before);
  assert.equal(media.lookup({ requestId: 'read' }, 'B', 1), undefined);
  assert.equal(media.lookup({ operationId: c.operationId }, 'A', 1)?.effect, 'committed');
  const view = media.lookup({ operationId: c.operationId });
  view!.effect = 'unknown';
  assert.equal(media.lookup({ operationId: c.operationId })?.effect, 'committed');
  assert.ok(!JSON.stringify(before).includes('private body'));
  assert.equal(media.lookup({ requestId: 'send' })?.state, 'unknown');
  pending.resolve({ value: 'late', effect: 'committed' });
  await assert.rejects(late, { code: 'UNKNOWN', operationId: issued.operationId });
  assert.equal(media.lookup({ requestId: 'send' })?.state, 'unknown');
  await assert.rejects(media.invoke(c, 'new', allow), { code: 'CLOSING' });
});

test('M06: managed manifests cannot overload read or subscribe with hidden writes', t => {
  for (const name of ['read', 'subscribe']) {
    const { media } = fixture(t, {
      managed: {
        unexpected: {
          ...winner,
          manifest: { [name]: { effect: 'write', topic: 'work' } },
        },
      },
    });
    assert.throws(() => media.mount(medium, { ...stream, adapter: 'unexpected' }), { code: 'INVALID' });
  }
});

for (const finish of [false, true])
  test(`M03: interrupted host reviews a receipt without replay (finishOn=${finish})`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'anyswarm-interrupted-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const entry = new URL('../../src/run/index.js', import.meta.url).href;
    const adapters = new URL('../../src/adapters/index.js', import.meta.url).href;
    const script = `
    import { localProvider, scriptExecutor } from ${JSON.stringify(adapters)};
    import { createHost } from ${JSON.stringify(entry)};
    import { writeFileSync } from 'node:fs';
    // A resident member guarantees the process exits before asynchronous shutdown can publish the summary.
    const provider = localProvider();
    const executor = scriptExecutor(() => process.exit(20));
    const host = createHost({ profiles: { idle: { provider, executor } }, directory: process.argv[1] });
    const limits = { maxMembers:1, maxConcurrent:1, maxActivations:1, maxQueue:1,
      maxSubscriptions:1, maxRedeliveries:1, deadlineMs:10000, turnMs:1000 };
    let board, idle;
    const handle = await host.start({
      name:'aborted',
      async setup(env) {
        board = await env.mount('board', ${JSON.stringify(stream)}, {requestId:'mount'});
        idle = await env.spawn({name:'idle', profile:'idle'}, {requestId:'spawn'});
        if (${finish}) await env.finishOn({ medium:board, topic:'work' }, {requestId:'terminal'});
      },
      async controller(env) {
        const result = await env.invoke(board,'append',{ topic:'work', data:'private' },{requestId:'save'});
        writeFileSync(1, JSON.stringify({run:env.run, operationId:result.operationId, idle}));
        process.exit(19);
      }
    },null,limits,{requestId:'start'});
    await handle.result();
  `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, directory], {
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(child.status, 19, child.stderr);
    const { run, operationId, idle } = JSON.parse(child.stdout);
    const host = createHost({ directory, profiles: {} });
    const handle = await host.reopenForReview(run);
    assert.equal('input' in handle, false);
    assert.equal('start' in handle, false);
    const byId = await handle.lookup({ operationId });
    assert.equal(byId.effect, 'committed');
    assert.deepEqual(await handle.lookup({ requestId: 'save' }), byId);
    assert.equal(existsSync(join(directory, run.id, 'record.json')), false);
    const report = await handle.reconcile({ requestId: 'review' });
    assert.equal(report.evidence, 'partial');
    assert.equal(report.resources, 'pending');
    assert.ok(report.unresolved.includes(idle.id), 'retain ownership across host exit');
    assert.equal(report.outcome, finish ? 'completed' : 'failed');
    if (finish) assert.equal((report.result as { cursor: string }).cursor, byId.version);
    const db = new DatabaseSync(join(directory, run.id, 'media.sqlite'), { readOnly: true });
    try {
      const owner = db.prepare('SELECT * FROM program_allocations WHERE agent=?').get(idle.id);
      assert.equal(owner?.generation, idle.generation);
      assert.equal(owner?.provider, 'local');
      assert.equal(owner?.deployment, run.id);
      assert.equal(owner?.resource_key, idle.id);
      assert.equal(owner?.released, 0);
      assert.ok(owner?.operation);
      assert.equal(db.prepare('SELECT count(*) AS total FROM media_changes').get()?.total, 1);
      assert.equal(db.prepare('SELECT count(*) AS total FROM media_receipts').get()?.total, 1);
    } finally {
      db.close();
    }
  });

test('P07: a terminal decision commits with the first matching change or rolls back with the receipt', async t => {
  const { media, probe, counts, path } = fixture(t, { terminal: s => s.topic === 'work' });
  media.mount(medium, stream);
  const submit = () => command({ topic: 'work', data: 1 });
  probe.exec("CREATE TRIGGER fail_terminal AFTER INSERT ON media_terminal BEGIN SELECT RAISE(ABORT, 'injected'); END");
  await assert.rejects(media.invoke(submit(), 'failed', allow), /injected/);
  assert.deepEqual(counts(), [0, 0, 0]);
  assert.equal(media.terminalChange(), undefined);
  probe.exec('DROP TRIGGER fail_terminal');
  await media.invoke(command({ topic: 'other', data: 0 }), 'later', allow);
  assert.equal(media.terminalChange(), undefined);
  const winner = await media.invoke(submit(), 'first', allow);
  assert.deepEqual(media.terminalChange(), winner.value);
  await media.invoke(submit(), 'second', allow);
  media.close();
  assert.deepEqual(media.terminalChange(), winner.value);
  const review = new Media({ runId: medium.run, path, review: true });
  try {
    assert.deepEqual(review.terminalChange(), winner.value);
    assert.throws(() => review.mount(medium, stream), { code: 'DENIED' });
  } finally {
    review.close();
  }
});

test('R04: failed attached discovery retains its connection for cleanup and blocks all business calls', async () => {
  let live = 0;
  const media = new Media({
    runId: medium.run,
    attached: {
      invalid() {
        live++;
        return {
          manifest: { send: { effect: 'write', topic: '' } },
          capabilities: [],
          async invoke() {
            throw Error('unauthorized dispatch');
          },
          async disconnect() {
            live--;
          },
        };
      },
    },
  });
  try {
    assert.throws(() => media.mount(medium, { adapter: 'invalid', ownership: 'attached', config: {} }), {
      code: 'INVALID',
    });
    assert.equal(media.isAttached(medium), true);
    await assert.rejects(media.invoke(command({}, 'send'), 'invalid', allow), { code: 'CLOSING' });
    await media.stop(medium);
    assert.equal(live, 0);
  } finally {
    media.close();
  }
});

test('R04: failed setup disconnects an attached factory that returned an invalid manifest', async () => {
  let opened = 0;
  let disconnected = 0;
  const host = createHost({
    profiles: {},
    attached: {
      invalid() {
        opened++;
        return {
          manifest: { send: { effect: 'write', topic: '' } },
          capabilities: [],
          async invoke() {
            throw Error('unexpected dispatch');
          },
          async disconnect() {
            disconnected++;
          },
        };
      },
    },
  });
  const run = await host.start(
    {
      name: 'broken-connection',
      async setup(env) {
        await env.mount('bad', { adapter: 'invalid', ownership: 'attached', config: {} }, { requestId: 'bad' });
      },
    },
    null,
    {
      maxMembers: 1,
      maxConcurrent: 1,
      maxActivations: 1,
      maxQueue: 1,
      maxSubscriptions: 1,
      maxRedeliveries: 1,
      deadlineMs: 5000,
      turnMs: 1000,
    },
    { requestId: 'start' },
  );
  const report = await run.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.resources, 'released');
  assert.equal(opened, 1);
  assert.equal(disconnected, opened);
});

test('managed state publishes the last draft only on commit and before a lost reply', async t => {
  const { managedState } = await import('@anyswarm/core/adapters');
  const mirror = managedState({ count: 0 });
  let saved: ManagedWrite | undefined;
  let entered = 0;
  const domain: ManagedDefinition = {
    manifest: { bump: { topic: 'work', effect: 'write' }, get: { topic: 'work', effect: 'read' } },
    run(tx) {
      entered++; saved = tx;
      mirror.stage(tx, { count: 2 });
      mirror.stage(tx, { count: 1 });
      assert.equal(mirror.value.count, 0);
      tx.put('count', 1);
      tx.append('work', 1);
      return 1;
    },
  };
  const { media, counts } = fixture(t, { managed: { domain }, onCommit() {
    assert.equal(mirror.value.count, 1);
    throw Error('lost reply');
  }});
  media.mount(medium, { ...stream, adapter: 'domain' });
  await assert.rejects(media.invoke(command(null,'get'), 'read', allow), {code:'DENIED'});
  const action = command(null,'bump');
  await assert.rejects(media.invoke(action,'logical',()=>{ if (entered > 1) throw Error('fenced') }),/fenced/);
  assert.deepEqual(counts(),[0,0,0]);
  assert.equal(mirror.value.count, 0);
  await assert.rejects(media.invoke(action,'logical',allow),/lost reply/);
  assert.throws(()=>mirror.stage(saved!,{count:3}),{code:'CLOSING'});
  assert.equal((await media.invoke(action,'logical',allow)).value,1);
  assert.equal(mirror.value.count,1);
  assert.equal(entered,3);
  assert.deepEqual(counts(),[1,1,1]);
});
