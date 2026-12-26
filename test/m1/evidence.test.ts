import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';
import { Recorder, readOnly } from '../../src/analysis/recorder.js';
import type { Fact, Report, RunRef, SafetyEnvelope } from '../../src/contracts/sdk.js';

const run: RunRef = { kind: 'run', id: 'r1', run: 'r1', generation: 1 };
const limits: SafetyEnvelope = {
  maxMembers: 2,
  maxActivations: 10,
  maxConcurrent: 1,
  maxQueue: 8,
  maxSubscriptions: 3,
  maxRedeliveries: 1,
  deadlineMs: 10_000,
  turnMs: 1_000,
};
const complete: Report = {
  runId: run.id,
  outcome: 'completed',
  result: { changeId: 'final' },
  execution: 'stopped',
  resources: 'released',
  artifacts: 'na',
  evidence: 'complete',
  unresolved: [],
  usage: { activations: 2, inputTokens: 3, cost: null },
};
const medium = { ...run, kind: 'medium', id: 'm' } as const;
const reader = { ...run, kind: 'agent', id: 'B' } as const;
const sub = { ...run, kind: 'subscription', id: 'sub' } as const;
const turnA = { ...run, kind: 'activation', id: 'xA' } as const;
const turnB = { ...run, kind: 'activation', id: 'xB' } as const;

function fixture() {
  const r = new Recorder(run, limits);
  r.emit('run.preparing');
  r.emit('binding.changed', {
    subject: reader,
    data: {
      mediumId: 'm',
      version: 1,
      grants: [
        { topic: 'drafts', ops: ['subscribe', 'read'] },
        { topic: 'final', ops: ['append'] },
      ],
    },
  });
  r.emit('subscription.created', {
    subject: sub,
    actorId: 'B',
    data: { mediumId: 'm', topic: 'drafts', grantVersion: 1 },
  });
  r.emit('run.open');
  r.emit('activation.dispatched', { subject: turnA, actorId: 'A' });
  r.emit('medium.committed', {
    subject: medium,
    actorId: 'A',
    operationId: 'opA',
    data: { topic: 'drafts', changeId: 'draft' },
  });
  r.emit('wake.eligible', { subject: sub, actorId: 'B', data: { mediumId: 'm', topic: 'drafts', grantVersion: 1 } });
  r.emit('activation.failed', { subject: turnA, actorId: 'A' });
  r.emit('activation.dispatched', { subject: turnB, actorId: 'B', data: { trigger: 'change', subscriptionId: 'sub' } });
  r.emit('medium.read', { subject: medium, actorId: 'B', data: { subscriptionId: 'sub', changeIds: ['draft'] } });
  r.emit('medium.committed', {
    subject: medium,
    actorId: 'B',
    operationId: 'opB',
    data: { topic: 'final', op: 'append', changeId: 'final', grantVersion: 1 },
  });
  r.emit('run.closing', { data: { outcome: 'completed', changeId: 'final' } });
  r.emit('activation.settled', { subject: turnB, actorId: 'B' });
  r.emit('usage.reported', { data: { activations: 2, attempts: 3, inputTokens: 3, cost: null } });
  r.emit('run.closed');
  r.close();
  return r.exportRecord(complete);
}

test('M1 E01 snapshot handoff, bounded independent readers, abort and late reconciliation', async () => {
  const r = new Recorder(run, limits, { window: 2 });
  const { cursor: after } = await r.snapshot();
  const stale = r.watch(run, { after })[Symbol.asyncIterator]();
  const first = r.emit('run.open');
  const abort = new AbortController();
  const fast = r.watch(run, { after, signal: abort.signal })[Symbol.asyncIterator]();
  assert.deepEqual((await fast.next()).value, first);
  const waiting = fast.next();
  r.emit('run.quiescent');
  assert.equal((await waiting).value.kind, 'run.quiescent');
  r.emit('run.closing');
  await assert.rejects(stale.next(), { code: 'GAP' });
  assert.equal((await fast.next()).value.kind, 'run.closing');
  const pending = fast.next();
  abort.abort();
  assert.equal((await pending).done, true);
  await assert.rejects(
    r
      .watch(run, { after: 'not-observation' as typeof after })
      [Symbol.asyncIterator]()
      .next(),
    { code: 'GAP' },
  );
  await assert.rejects(r.snapshot({ ...reader, run: 'foreign' }), { code: 'DENIED' });
  r.emit('run.closed');
  r.close();
  r.emit('resource.released', { subject: reader });
  const facts = [...openRecord(r.exportRecord(complete)).history()];
  assert.equal(facts.length, 5);
  assert.equal(facts.at(-1)?.kind, 'resource.released');
  const observer = readOnly(r);
  assert.deepEqual(Object.keys(observer).sort(), ['snapshot', 'watch']);
  assert.ok(Object.isFrozen(observer));
  const { snapshot, watch } = observer;
  const position = await snapshot(reader);
  assert.deepEqual(position.target, reader);
  await assert.rejects(snapshot({ ...reader, generation: 2 }), { code: 'DENIED' });
  assert.equal((await watch(reader, { after: position.cursor })[Symbol.asyncIterator]().next()).done, true);
});

test('M1 E02 open a record without application code, service processes, filesystem modules or network', () => {
  const bytes = fixture();
  // Import the compiled public reader as a data URL: relative imports cannot resolve.
  const source = readFileSync(new URL('../../src/analysis/index.js', import.meta.url));
  const script = `
    globalThis.fetch = () => { throw Error('network') };
    const reader = await import('data:text/javascript;base64,${source.toString('base64')}');
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const record = reader.openRecord(Buffer.concat(chunks));
    console.log(record.verify().verdict);
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { input: bytes, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'consistent');
  const r = openRecord(bytes);
  const [draft] = r.history({ operationId: 'opA' });
  const [wake] = r.history({ kind: 'wake.eligible' });
  const [dispatch] = r.history({ kind: 'activation.dispatched', actorId: 'B' });
  const [read] = r.history({ kind: 'medium.read' });
  const [final] = r.history({ operationId: 'opB' });
  const [closing] = r.history({ kind: 'run.closing' });
  for (const [cause, effect] of [
    [draft, wake],
    [wake, dispatch],
    [dispatch, read],
    [read, final],
    [final, closing],
  ]) {
    assert.ok(effect.causes.includes(cause.id));
  }
  read.kind = 'edited';
  assert.equal([...r.history({ kind: 'medium.read' })].length, 1);
  assert.deepEqual(r.report(), complete);
});

function mutate(edit: (facts: Fact[], body: Record<string, unknown>) => void) {
  const body = JSON.parse(new TextDecoder().decode(fixture()));
  edit(body.facts, body);
  return openRecord(new TextEncoder().encode(JSON.stringify(body)));
}

test('M1 E03 independently distinguish observed violations from lost evidence', () => {
  const verdict = (edit: Parameters<typeof mutate>[0]) => mutate(edit).verify().verdict;
  assert.equal(
    verdict(f => f.splice(7, 1)),
    'inconclusive',
  ); // missing release is not proof of overlap
  assert.equal(
    verdict(f => f.pop()),
    'inconclusive',
  );
  assert.equal(
    verdict(f => {
      f[9].causes = [];
    }),
    'inconclusive',
  );
  assert.equal(
    verdict((_, r) => {
      r.schemaVersion = 22;
    }),
    'inconclusive',
  );
  assert.equal(
    verdict(f => {
      f[10].operationId = 'opA';
    }),
    'violated',
  );
  assert.equal(
    verdict(f => {
      f[7].kind = 'activation.unknown';
    }),
    'violated',
  );
  assert.equal(
    verdict(f => {
      f[10].data = { grantVersion: 0 };
    }),
    'violated',
  );
  assert.equal(
    verdict(f => {
      f[2].data = { mediumId: 'm', topic: 'drafts', grantVersion: 2 };
    }),
    'violated',
  );
  for (const ops of [[], ['subscribe'], ['read']]) {
    assert.equal(
      verdict(f => {
        f[1].data = {
          mediumId: 'm',
          version: 1,
          grants: [
            { topic: 'drafts', ops },
            { topic: 'final', ops: ['append'] },
          ],
        };
      }),
      'violated',
    );
  }
  assert.equal(
    verdict(f => {
      f[1].data = { mediumId: 'm', version: 1, grants: [] };
    }),
    'violated',
  );
  assert.equal(
    verdict(f => {
      f[1].data = { mediumId: 'm', version: 1, grants: [{ topic: 'drafts', ops: ['subscribe', 'read', 'append'] }] };
    }),
    'violated',
  ); // right operation on the wrong topic
  assert.equal(
    verdict(f => {
      f[10].data = { topic: 'final', op: 'delete', changeId: 'final', grantVersion: 1 };
    }),
    'violated',
  ); // wrong operation on the right topic
  assert.equal(
    verdict(f => {
      f[1].data = { mediumId: 'm', version: 1 };
    }),
    'inconclusive',
  );
  const limited = new Recorder(run, limits, { maxFacts: 2 });
  for (const kind of ['run.open', 'run.closing', 'run.closed']) limited.emit(kind);
  assert.equal(openRecord(limited.exportRecord(complete)).verify().verdict, 'inconclusive');
  assert.throws(() => openRecord(new Uint8Array([0xff])), { code: 'INVALID' });
});

test('M1 E04 missing summary retains prior commit, usage and unknown spend without replay', () => {
  const r = mutate((_, body) => {
    delete body.report;
  });
  assert.equal(r.verify().verdict, 'inconclusive');
  assert.equal(r.report().evidence, 'partial');
  assert.equal(r.report().outcome, 'completed');
  assert.deepEqual(r.report().usage, { activations: 2, attempts: 3, inputTokens: 3, cost: null });
  assert.equal([...r.history({ kind: 'medium.committed' })].length, 2);
});

test('M1 E03 reject contradictory usage totals and retain cumulative counts after truncation', () => {
  const wrongReport = mutate((_, body) => {
    body.report = { ...complete, usage: { activations: 0 } };
  });
  assert.equal(wrongReport.verify().verdict, 'violated');
  const wrongEvent = mutate(facts => {
    facts.find(f => f.kind === 'usage.reported')!.data = { activations: 3 };
  });
  assert.equal(wrongEvent.verify().verdict, 'violated');
  const truncated = mutate((facts, body) => {
    delete body.report;
    facts.splice(0, 11);
  });
  assert.equal(truncated.verify().verdict, 'inconclusive');
  assert.deepEqual(truncated.report().usage, { activations: 2, attempts: 3, inputTokens: 3, cost: null });
});

test('M1 E04 review rejects a foreign archive or database even after opening the handle', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'anyswarm-review-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const host = createHost({ profiles: {}, directory });
  const program = defineSwarm({
    name: 'review',
    async setup() {},
    async controller(env) {
      await env.finish(null, { requestId: 'finish' });
    },
  });
  const a = await host.start(program, null, limits, { requestId: 'a' });
  const b = await host.start(program, null, limits, { requestId: 'b' });
  await Promise.all([a.result(), b.result()]);
  const review = await createHost({ profiles: {}, directory }).reopenForReview(a.run);
  assert.equal((await review.reconcile({ requestId: 'original' })).runId, a.run.id);
  const archive = join(directory, a.run.id, 'record.json');
  const original = readFileSync(archive);
  copyFileSync(join(directory, b.run.id, 'record.json'), archive);
  await assert.rejects(review.reconcile({ requestId: 'foreign' }), { code: 'CONFLICT' });
  await assert.rejects(review.exportRecord(), { code: 'CONFLICT' });
  writeFileSync(archive, original);
  copyFileSync(join(directory, b.run.id, 'media.sqlite'), join(directory, a.run.id, 'media.sqlite'));
  await assert.rejects(review.reconcile({ requestId: 'wrong-db' }), { code: 'CONFLICT' });
  await assert.rejects(review.exportRecord(), { code: 'CONFLICT' });
});

test('M1 E05 project facts and summaries without arbitrary text, credentials, proof or caller request IDs', async () => {
  const secret = 'CANARY_PRIVATE_MATERIAL';
  const r = new Recorder(run, limits);
  const { cursor: after } = await r.snapshot();
  r.emit('command.rejected', {
    actorId: 'B',
    operationId: 'opaque',
    data: {
      code: 'DENIED',
      input: secret,
      value: secret,
      details: { stderr: secret },
      error: secret,
      proof: secret,
      url: secret,
      password: secret,
      requestId: secret,
      message: secret,
    },
  });
  r.emit('medium.read', { subject: medium, data: { changeIds: [secret] } });
  r.close();
  const fact = (await r.watch(run, { after })[Symbol.asyncIterator]().next()).value;
  assert.deepEqual(fact.data, { code: 'DENIED' });
  assert.equal(fact.operationId, 'opaque');
  const bytes = r.exportRecord({
    ...complete,
    result: { text: secret, changeId: secret },
    unresolved: [secret],
    usage: { model: secret, cost: null },
  });
  assert.ok(!new TextDecoder().decode(bytes).includes(secret));
});
