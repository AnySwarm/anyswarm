import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { livePlan } from '../../../benchmarks/fidelity/live-plan.js';
import { windows, type Arm } from '../../../benchmarks/fidelity/live/types.js';

test('both sides of each pair use the registered half hour in the nine serial conditions', async () => {
  const plan = await livePlan([], fileURLToPath(import.meta.url));
  assert.equal(plan.requests, 0);
  assert.equal(plan.maximumSimultaneousExperiments, 1);
  assert.equal(plan.cases.length, 9);
  assert.equal(plan.teamMinutes, 182);
  assert.equal(plan.candidateMinutes, 122);
  for (const row of plan.cases) {
    const arm = (row.mode === 'source-variant' ? 'source-' + row.group : row.group) as Arm;
    assert.equal(row.minutes, windows[arm]);
    if (['L', 'A'].includes(row.group)) assert.equal(row.minutes, 30);
    assert.ok(row.members <= 4);
    assert.equal(row.maxSubmissions, 1);
  }
});
