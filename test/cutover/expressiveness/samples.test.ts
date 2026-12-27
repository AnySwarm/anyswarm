import { test } from 'node:test';
import assert from 'node:assert/strict';
import { campaign, type Case } from '../../../benchmarks/expressiveness/campaign.js';
import { describeTrial } from '../../../benchmarks/expressiveness/sample.js';

test('all frozen case definitions can be inspected before deployment without creating a lease', () => {
  const plans = Object.fromEntries(Object.keys(campaign).map(key => [key, describeTrial(key as Case)]));
  for (const plan of Object.values(plans)) {
    assert.ok(plan.maxMembers <= 4);
    assert.ok(plan.maxConcurrent <= 4);
    assert.match(plan.instructions, /^[0-9a-f]{64}$/);
    assert.match(plan.tools, /^[0-9a-f]{64}$/);
    assert.match(plan.media, /^[0-9a-f]{64}$/);
  }
  for (const id of ['P1','P2','P3','P4','P5']) {
    assert.equal(plans[id].name, plans.P0.name);
    assert.equal(plans[id].instructions, plans.P0.instructions);
    assert.equal(plans[id].tools, plans.P0.tools);
  }
  assert.equal(plans.G0.tools, plans.G1.tools);
  assert.equal(plans.R1.instructions, plans.R3.instructions);
  assert.notEqual(plans.L0.tools, plans.L1.tools);
});
