import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BudgetLedger, planDigest, type BudgetPlan } from './index.ts';

function plan(overrides: Partial<BudgetPlan> = {}): BudgetPlan {
  return {
    schema: 1,
    traffic: 'controlled',
    campaign: 'mock',
    attempts: 2,
    costUnits: 9,
    deadlineMs: 10_000,
    authorization: 'simulation-only',
    arms: [{ id: 'T', attempts: 2, costUnits: 9, mode: 'worst-case', maxWorstUnits: 6 }],
    ...overrides,
  };
}
async function fixture(t: TestContext, configured = plan()) {
  const directory = await mkdtemp(join(tmpdir(), 'workload-budget-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ledger.sqlite');
  const ledger = new BudgetLedger(path, configured, planDigest(configured));
  t.after(() => ledger.close());
  return { ledger, path, configured, directory };
}
const identity = (exchange: string, attempt = 1, arm = 'T') => ({ campaign: 'mock', arm, exchange, attempt });

test('simulated request and integer-cost reservations survive exact settlement and reject replay', async (t) => {
  const { ledger } = await fixture(t);
  assert.equal(ledger.reserve(identity('a'), 6, 0), true);
  assert.equal(ledger.reserve(identity('b'), 6, 0), false);
  assert.equal(ledger.settle(identity('a'), 2), true);
  assert.equal(ledger.settle(identity('a'), 2), false);
  assert.equal(ledger.reserve(identity('b'), 6, 0), true);
  assert.equal(ledger.settle(identity('b'), 4), true);
  assert.equal(ledger.reserve(identity('c'), 1, 0), false);
  assert.deepEqual(ledger.snapshot().campaign, {
    attempts: 2,
    spentUnits: 6,
    heldUnits: 0,
    frozen: false,
    closed: false,
  });
});

test('unknown cost freezes new attempts across reopening until explicit reconciliation', async (t) => {
  const { ledger, path, configured } = await fixture(
    t,
    plan({
      attempts: 3,
      arms: [{ id: 'T', attempts: 3, costUnits: 9, mode: 'worst-case', maxWorstUnits: 6 }],
    }),
  );
  assert.equal(ledger.reserve(identity('a'), 3, 0), true);
  assert.equal(ledger.unknown(identity('a')), true);
  assert.equal(ledger.reserve(identity('b'), 3, 0), false);
  ledger.close();
  const restored = new BudgetLedger(path, configured, planDigest(configured));
  t.after(() => restored.close());
  assert.equal(restored.snapshot().campaign.heldUnits, 3);
  assert.equal(restored.snapshot().campaign.frozen, true);
  assert.equal(restored.reserve(identity('a'), 3, 0), false);
  assert.equal(restored.resumeAfterReconciliation(), false);
  assert.equal(restored.settle(identity('a'), 2), true);
  assert.equal(restored.reserve(identity('b'), 3, 0), false);
  assert.equal(restored.resumeAfterReconciliation(), true);
  assert.equal(restored.reserve(identity('b'), 3, 0), true);
});

test('every retry consumes its own attempt and settlement is idempotent', async (t) => {
  const { ledger } = await fixture(t);
  assert.equal(ledger.reserve(identity('x', 1), 3, 0), true);
  assert.equal(ledger.reserve(identity('x', 2), 3, 0), false);
  assert.equal(ledger.settle(identity('x', 1), 2), true);
  assert.equal(ledger.settle(identity('x', 1), 2), false);
  assert.equal(ledger.reserve(identity('x', 2), 3, 0), true);
  assert.equal(ledger.reserve(identity('x', 3), 3, 0), false);
  assert.throws(() => ledger.reserve(identity('x', 4), 3, 0), { code: 'BLOCKED' });
});

test('a reservation persists before an abrupt process exit and never restores spent attempt allowance', async (t) => {
  const { ledger, path, configured } = await fixture(t);
  ledger.close();
  const { spawnSync } = await import('node:child_process');
  const moduleUrl = new URL('./index' + (import.meta.url.endsWith('.ts') ? '.ts' : '.js'), import.meta.url)
    .href;
  const code = `import {BudgetLedger,planDigest} from ${JSON.stringify(moduleUrl)};
    const plan=JSON.parse(process.argv[1]); const db=new BudgetLedger(process.argv[2],plan,planDigest(plan));
    if (!db.reserve({campaign:'mock',arm:'T',exchange:'crash',attempt:1},6,0)) process.exit(2);
    process.exit(17);`;
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify(configured), path],
    { encoding: 'utf8' },
  );
  assert.equal(child.status, 17, child.stderr);
  const restored = new BudgetLedger(path, configured, planDigest(configured));
  t.after(() => restored.close());
  assert.equal(restored.snapshot().campaign.attempts, 1);
  assert.equal(restored.snapshot().campaign.heldUnits, 6);
  assert.equal(restored.snapshot().pending.length, 1);
  assert.equal(restored.reserve(identity('other'), 6, 0), false);
  assert.equal(restored.reserve(identity('crash'), 6, 0), false);
});

test('four independent processes racing the last request slot admit exactly one', async (t) => {
  const { ledger, path, configured } = await fixture(t);
  assert.equal(ledger.reserve(identity('seed'), 1, 0), true);
  assert.equal(ledger.settle(identity('seed'), 1), true);
  const { spawn } = await import('node:child_process');
  const moduleUrl = new URL('./index' + (import.meta.url.endsWith('.ts') ? '.ts' : '.js'), import.meta.url)
    .href;
  const code = `import {BudgetLedger,planDigest} from ${JSON.stringify(moduleUrl)};
    const plan=JSON.parse(process.argv[1]); const db=new BudgetLedger(process.argv[2],plan,planDigest(plan));
    process.send('ready'); process.once('message',()=>{
      const admitted=db.reserve({campaign:'mock',arm:'T',exchange:process.argv[3],attempt:1},6,0);
      db.close(); process.send(admitted,()=>process.exit(0));
    });`;
  const children = Array.from({ length: 4 }, (_, n) =>
    spawn(
      process.execPath,
      ['--input-type=module', '-e', code, JSON.stringify(configured), path, 'peer-' + n],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
    ),
  );
  t.after(() =>
    children.forEach((child) => {
      if (child.exitCode === null) child.kill();
    }),
  );
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve, reject) => {
          child.once('message', (message) =>
            message === 'ready' ? resolve() : reject(Error('unexpected handshake')),
          );
          child.once('error', reject);
          child.once('exit', (code) => {
            if (code !== 0) reject(Error('child failed ' + code));
          });
        }),
    ),
  );
  const answers = children.map(
    (child) =>
      new Promise<boolean>((resolve, reject) => {
        child.once('message', (message) => resolve(message === true));
        child.once('error', reject);
        child.send('go');
      }),
  );
  assert.equal((await Promise.all(answers)).filter(Boolean).length, 1);
  assert.equal(ledger.snapshot().campaign.attempts, 2);
  assert.equal(ledger.snapshot().campaign.heldUnits, 6);
});

test('dedicated quota reserves the entire arm until confirmed accounting and cleanup', async (t) => {
  const configured = plan({
    attempts: 6,
    costUnits: 9,
    arms: [
      { id: 'T', attempts: 3, costUnits: 6, mode: 'dedicated-quota', quotaEnforced: true },
      { id: 'S', attempts: 3, costUnits: 3, mode: 'worst-case', maxWorstUnits: 3 },
    ],
  });
  const { ledger } = await fixture(t, configured);
  assert.equal(ledger.reserve(identity('wrong-order', 1, 'S'), 1, 0), false);
  assert.equal(ledger.reserve(identity('a'), 0, 0), true);
  assert.equal(ledger.snapshot().campaign.heldUnits, 6);
  assert.equal(ledger.reserve(identity('b'), 0, 0), true);
  assert.equal(ledger.snapshot().campaign.heldUnits, 6);
  assert.equal(ledger.finishArm('T', true), false);
  assert.equal(ledger.settle(identity('a'), 2), true);
  assert.equal(ledger.settle(identity('b'), 3), true);
  assert.equal(ledger.snapshot().campaign.heldUnits, 6);
  assert.equal(ledger.finishArm('T', false), false);
  assert.equal(ledger.reserve(identity('not-yet', 1, 'S'), 3, 0), false);
  assert.equal(ledger.finishArm('T', true), true);
  assert.equal(ledger.snapshot().campaign.spentUnits, 5);
  assert.equal(ledger.snapshot().campaign.heldUnits, 0);
  assert.equal(ledger.reserve(identity('next', 1, 'S'), 3, 0), true);
});

test('wrong authorization, changed plan, unknown pricing, model mode and malformed costs fail closed', async (t) => {
  const { path, configured, ledger } = await fixture(t);
  assert.throws(() => new BudgetLedger(path, configured, 'changed'), { code: 'BLOCKED' });
  const changed = plan({ costUnits: 8 });
  assert.throws(() => new BudgetLedger(path, changed, planDigest(changed)), { code: 'BLOCKED' });
  for (const bad of [
    { ...configured, traffic: 'real-model' },
    { ...configured, authorization: null },
    { ...configured, arms: [{ id: 'T', attempts: 2, costUnits: 9, mode: 'unknown' }] },
    {
      ...configured,
      arms: [{ id: 'T', attempts: 2, costUnits: 9, mode: 'dedicated-quota', quotaEnforced: false }],
    },
  ])
    assert.throws(() => new BudgetLedger(path, bad as BudgetPlan, planDigest(bad as BudgetPlan)), {
      code: 'BLOCKED',
    });
  assert.throws(() => ledger.reserve(identity('fraction'), 1.5, 0), { code: 'BLOCKED' });
  assert.throws(() => ledger.reserve(identity('too-large'), 7, 0), { code: 'BLOCKED' });
  assert.throws(() => ledger.reserve({ ...identity('wrong'), campaign: 'other' }, 1, 0), { code: 'BLOCKED' });
  assert.equal(ledger.reserve(identity('late'), 1, configured.deadlineMs), false);
  assert.equal(ledger.snapshot().campaign.attempts, 0);
  ledger.stop();
  assert.equal(ledger.reserve(identity('closed'), 1, 0), false);
});

test('the mock transport reserves before fetch, retries have separate identities and real endpoints are unavailable', async (t) => {
  const { startMockUpstream, simulateAttempt } = await import('./mock.ts');
  const { ledger } = await fixture(t);
  const upstream = await startMockUpstream((id) => {
    assert.equal(ledger.snapshot().pending.length, 1);
    assert.equal(ledger.snapshot().campaign.attempts, id.attempt);
    return { costUnits: 1, value: 17 };
  });
  t.after(() => upstream.close());
  assert.deepEqual(await simulateAttempt(ledger, {} as typeof upstream, identity('x'), 2, { nowMs: 0 }), {
    status: 'blocked',
  });
  assert.equal(ledger.snapshot().campaign.attempts, 0);
  assert.deepEqual(await simulateAttempt(ledger, upstream, identity('x'), 2, { nowMs: 0 }), {
    status: 'settled',
    value: 17,
  });
  assert.deepEqual(await simulateAttempt(ledger, upstream, identity('x'), 2, { nowMs: 0 }), {
    status: 'blocked',
  });
  assert.deepEqual(await simulateAttempt(ledger, upstream, identity('x', 2), 2, { nowMs: 0 }), {
    status: 'settled',
    value: 17,
  });
  assert.deepEqual(await simulateAttempt(ledger, upstream, identity('x', 3), 2, { nowMs: 0 }), {
    status: 'blocked',
  });
  assert.equal(upstream.requests.length, 2);
  assert.equal(ledger.snapshot().campaign.spentUnits, 2);
});

test('a lost mock response holds its reservation, freezes new sends and is not replayed after reopen', async (t) => {
  const { startMockUpstream, simulateAttempt } = await import('./mock.ts');
  const { ledger, path, configured } = await fixture(t);
  const reached = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const upstream = await startMockUpstream(async () => {
    reached.resolve();
    await release.promise;
    return { costUnits: 1, value: 17 };
  });
  t.after(() => upstream.close());
  const abort = new AbortController();
  const sending = simulateAttempt(ledger, upstream, identity('write'), 6, { nowMs: 0, signal: abort.signal });
  await reached.promise;
  abort.abort();
  assert.deepEqual(await sending, { status: 'unknown' });
  release.resolve();
  ledger.close();
  const restored = new BudgetLedger(path, configured, planDigest(configured));
  t.after(() => restored.close());
  assert.deepEqual(await simulateAttempt(restored, upstream, identity('write'), 6, { nowMs: 0 }), {
    status: 'blocked',
  });
  assert.deepEqual(await simulateAttempt(restored, upstream, identity('other'), 1, { nowMs: 0 }), {
    status: 'blocked',
  });
  assert.equal(upstream.requests.length, 1);
  assert.equal(restored.snapshot().campaign.heldUnits, 6);
});

test('the three independent budget examples retain their exact boolean outcomes', async (t) => {
  const { readFile } = await import('node:fs/promises');
  const data = JSON.parse(await readFile('benchmarks/workload/cases.json', 'utf8'));
  for (const row of data.ledger) {
    const configured = plan({
      attempts: row.cap,
      costUnits: row.units,
      arms: [
        { id: 'T', attempts: row.cap, costUnits: row.units, mode: 'worst-case', maxWorstUnits: row.units },
      ],
    });
    const { ledger } = await fixture(t, configured);
    const outcomes = row.ops.map(([action, key, units]: [string, string, number]) => {
      const id = identity(key);
      return action === 'reserve'
        ? ledger.reserve(id, units, 0)
        : action === 'unknown'
          ? ledger.unknown(id)
          : ledger.settle(id, units);
    });
    assert.deepEqual(outcomes, row.expected, row.id);
  }
});

test('sent reservations can finish after the deadline, but no new call or fourth retry enters', async (t) => {
  const { ledger } = await fixture(
    t,
    plan({
      attempts: 8,
      costUnits: 9,
      arms: [{ id: 'T', attempts: 8, costUnits: 9, mode: 'worst-case', maxWorstUnits: 6 }],
    }),
  );
  assert.equal(ledger.reserve(identity('x'), 2, 9999), true);
  assert.equal(ledger.reserve(identity('y'), 1, 10000), false);
  assert.equal(ledger.settle(identity('x'), 1), true);
  assert.equal(ledger.reserve(identity('x', 2), 2, 9999), true);
  assert.equal(ledger.settle(identity('x', 2), 1), true);
  assert.equal(ledger.reserve(identity('x', 3), 2, 9999), true);
  assert.equal(ledger.settle(identity('x', 3), 1), true);
  assert.throws(() => ledger.reserve(identity('x', 4), 2, 9999), { code: 'BLOCKED' });
  assert.equal(ledger.snapshot().campaign.attempts, 3);
});
