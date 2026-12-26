import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertReleased, runCost } from './cost.js';

test('F07: a fresh command in every round reuses the member workspace and leaves no writer or lease', async () => {
  const cli = fileURLToPath(new URL('./cost-cli.js', import.meta.url));
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    timeout: 75_000, encoding: 'utf8',
  });
  const result = invoke('--members', '4', '--rounds', '3');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.config, { members: 4, rounds: 3 });
  const { counts, leases, ms } = report.sample;
  assert.deepEqual(counts, { allocations: 4, dispatched: 12, settled: 12, probes: 12, released: 4 });
  assertReleased(leases, 4);
  assert.equal(ms.allocate.n, 4);
  assert.equal(ms.spawn.n, 4);
  assert.equal(ms.firstActivation.n, 4);
  assert.equal(ms.reusedActivation.n, 8);
  assert.equal(ms.rounds.length, 3);
  for (const n of [ms.setup, ms.cleanup, ms.total, ...ms.rounds,
    ...ms.allocate.samples, ...ms.spawn.samples, ...ms.firstActivation.samples, ...ms.reusedActivation.samples])
    assert.ok(Number.isFinite(n) && n > 0);
  assert.ok(ms.setup + ms.cleanup + ms.rounds.reduce((a: number, b: number) => a + b) <= ms.total);
  for (const change of [{ state: 'active' }, { writer: true }, { session: true }, { workspace: true }]) {
    const damaged = structuredClone(leases);
    Object.assign(damaged[0], change);
    assert.throws(() => assertReleased(damaged, 4), /Lease still live/);
  }
  assert.throws(() => assertReleased(leases.slice(1), 4), /Incomplete/);
  assert.equal(invoke('--rounds', '1').status, 1);
  assert.equal(invoke('--members', '4', '--members', '1').status, 1);
  await assert.rejects(runCost({ members: 32, rounds: 2 }), /members/);
});
