import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTeams, verifyTeams } from '../../../examples/swarm-program/expressiveness/teams.js';

test('expressiveness Teams guard ownership and dependencies while peers communicate directly', async () => {
  const result = await runTeams();
  assert.equal(result.report.outcome,'completed');
  assert.equal(result.report.resources,'released');
  assert.equal(result.value,25);
  assert.equal(result.conflicts,3);
  verifyTeams(result.calls);
  assert.throws(() => verifyTeams(result.calls.filter(c=>c.op!=='inbox')), /direct message/);
});
