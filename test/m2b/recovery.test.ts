import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { openRecord } from '../../src/analysis/index.js';
import { createHost, type RunRef, type Profile } from '../../src/run/index.js';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { id, limits, worker, setup, processProfile } from './crash.js';

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'program-recover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function startCrash(dir: string, mode = 'consumer'): RunRef {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./crash.js', import.meta.url)), '--crash-fixture', dir, mode],
    { timeout: 15000, encoding: 'utf8' },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  return JSON.parse(readFileSync(join(dir, 'run'), 'utf8'));
}
function host(
  dir: string,
  profile: Profile = { provider: localProvider(), executor: worker(dir, false) },
  version = 'v1',
) {
  return createHost({ directory: dir, version, durable: true, profiles: { worker: profile } });
}
function inspect(dir: string, r: RunRef) {
  const db = new DatabaseSync(join(dir, r.id, 'media.sqlite'), { readOnly: true });
  try {
    return db.prepare('SELECT request,operation FROM media_receipts ORDER BY request').all();
  } finally {
    db.close();
  }
}

test('D01: kill after a committed write, restore only the unacknowledged suffix, and reuse the operation', async t => {
  const dir = directory(t),
    r = startCrash(dir);
  const result = await host(dir).recover(r, id('resume'));
  assert.equal(result.kind, 'resumed');
  assert.equal(result.epoch, 2);
  const report = await result.handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(report.evidence, 'partial');
  assert.equal((report.usage as { activations: number }).activations, 3);
  assert.equal(readFileSync(join(dir, 'setups'), 'utf8'), '1');
  const actual = readFileSync(join(dir, 'observed'), 'utf8')
    .trim()
    .split('\n')
    .map(s => JSON.parse(s));
  assert.deepEqual(
    actual.map(a => a.n),
    [1, 2, 2],
  );
  assert.equal(actual[1].operationId, actual[2].operationId);
  assert.equal(actual[2].lookup, actual[1].operationId);
  const rows = inspect(dir, r);
  assert.deepEqual(
    rows.map(row => row.request),
    ['complete', 'item-1', 'item-2', 'seed1', 'seed2'],
  );
  const record = openRecord(await result.handle.exportRecord());
  assert.equal(record.verify().verdict, 'inconclusive');
  assert.equal([...record.history()][0].epoch, 2);
});

test('D02: the original Host and two recovery contenders can never dispatch concurrently', async t => {
  const dir = directory(t);
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let calls = 0;
  const profile = {
    provider: localProvider(),
    executor: scriptExecutor(async () => {
      calls++;
      entered.resolve();
      await release.promise;
    }),
  };
  const live = await host(dir, profile).start({ name: 'live', setup }, null, limits, id('live'));
  await entered.promise;
  await assert.rejects(host(dir).recover(live.run, id('other')), { code: 'CONFLICT' });
  release.resolve();
  await live.stop(id('stop'));
  assert.equal(calls, 1);
  const old = startCrash(dir);
  const outcomes = await Promise.allSettled([
    host(dir).recover(old, id('first')),
    host(dir).recover(old, id('second')),
  ]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  const fail = outcomes.find(x => x.status === 'rejected');
  assert.equal(fail?.reason.code, 'CONFLICT');
  for (const x of outcomes) if (x.status === 'fulfilled' && x.value.kind === 'resumed') await x.value.handle.result();
});

test('D03: a completed team with a lost summary never opens an executor or repeats setup', async t => {
  const dir = directory(t);
  const a = await host(dir).start({ name: 'done', setup }, null, limits, id('done'));
  const original = await a.result();
  assert.equal(original.outcome, 'completed');
  rmSync(join(dir, a.run.id, 'record.json'));
  const before = inspect(dir, a.run);
  let opens = 0;
  const executor = scriptExecutor(() => assert.fail());
  const open = executor.open;
  executor.open = async (...args) => {
    opens++;
    return open(...args);
  };
  for (const key of ['old', 'again']) {
    const result = await host(dir, { provider: localProvider(), executor }).recover(a.run, id(key));
    assert.equal(result.kind, 'terminal');
    assert.equal(result.report.outcome, 'completed');
    assert.deepEqual(result.report.result, original.result);
    assert.equal(result.report.evidence, 'partial');
  }
  assert.equal(opens, 0);
  assert.deepEqual(inspect(dir, a.run), before);
});

test('D04: interruption cannot reset the dispatch budget or extend an absolute deadline', async t => {
  for (const mode of ['budget', 'deadline']) {
    const dir = directory(t),
      r = startCrash(dir, mode);
    if (mode === 'deadline') await pause(1300);
    let runs = 0;
    const result = await host(dir, {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        runs++;
      }),
    }).recover(r, id('recover'));
    assert.notEqual(result.kind, 'pending');
    if (result.kind === 'pending') throw Error();
    const report = result.kind === 'resumed' ? await result.handle.result() : result.report;
    assert.equal(report.outcome, 'expired');
    assert.equal(runs, 0);
  }
});

test('D05: a different version, a foreign Run, and a corrupt checkpoint cannot take over', async t => {
  const dir = directory(t),
    r = startCrash(dir);
  await assert.rejects(host(dir, undefined, 'v2').recover(r, id('wrong')), { code: 'CONFLICT' });
  await assert.rejects(host(dir).recover({ ...r, run: 'other' }, id('foreign')), { code: 'DENIED' });
  const db = new DatabaseSync(join(dir, r.id, 'checkpoints.sqlite'));
  db.exec("UPDATE state SET hash='changed'");
  db.close();
  await assert.rejects(host(dir).recover(r, id('broken')), { code: 'CONFLICT' });
  assert.equal(inspect(dir, r).length, 4);
});

test('D06: a real worker loses its Host, its old deployment must drain before workspace reuse', async t => {
  const dir = directory(t),
    r = startCrash(dir, 'process');
  const pid = Number(readFileSync(join(dir, 'barrier'), 'utf8'));
  const wrong = await host(dir, processProfile(directory(t))).recover(r, id('wrong'));
  assert.equal(wrong.kind, 'pending');
  const replacement = host(dir, processProfile(dir));
  let result = await replacement.recover(r, id('resume'));
  for (let n = 0; n < 80 && result.kind === 'pending'; n++) {
    await pause(50);
    result = await replacement.recover(r, id('retry-' + n));
  }
  assert.equal(result.kind, 'resumed');
  const report = await result.handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const db = new DatabaseSync(join(dir, 'leases', 'leases.sqlite'), { readOnly: true });
  const rows = db.prepare('SELECT state,writer FROM leases').all();
  db.close();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].writer, null);
  assert.equal(rows[0].state, 'released');
  assert.equal(inspect(dir, r).filter(x => x.request === 'final').length, 1);
});

test('D14: a durable M1 terminal decision fences recovery before the checkpoint is updated', async t => {
  const dir = directory(t),
    r = startCrash(dir);
  const db = new DatabaseSync(join(dir, r.id, 'media.sqlite'));
  db.prepare("INSERT INTO media_terminal(id,outcome,change_ref) VALUES(1,'cancelled',NULL)").run();
  db.close();
  let activations = 0;
  const recovered = await host(dir, {
    provider: localProvider(),
    executor: scriptExecutor(() => {
      activations++;
    }),
  }).recover(r, id('cancelled'));
  assert.equal(recovered.kind, 'terminal');
  assert.equal(recovered.report.outcome, 'cancelled');
  assert.equal(recovered.report.evidence, 'partial');
  assert.equal(activations, 0);
  const review = await host(dir).reopenForReview(r);
  const report = await review.reconcile(id('check'));
  assert.equal(report.outcome, 'cancelled');
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.unresolved, []);
});
