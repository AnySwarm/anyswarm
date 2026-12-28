import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TeamWorkspace } from '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';

test('a preassigned task stays blocked until all dependencies complete and claims are exclusive', () => {
  const team = new TeamWorkspace({ lead: 'leader', members: ['left', 'right', 'writer'] });
  for (const task of [
    { id: 'a', depends: [] },
    { id: 'b', depends: [] },
    { id: 'c', depends: ['a', 'b'] },
  ])
    team.call('leader', 'create', { task });
  assert.deepEqual(team.call('leader', 'assign', { task: 'c', actor: 'writer' }), {
    status: 'assigned',
    owner: 'writer',
    blocked: true,
  });
  assert.deepEqual(team.call('writer', 'claim', { task: 'c' }), { status: 'rejected', code: 'BLOCKED' });
  assert.equal(team.call('left', 'claim', { task: 'a' }).status, 'claimed');
  assert.equal(team.call('right', 'claim', { task: 'a' }).status, 'rejected');
  team.call('left', 'complete', { task: 'a' });
  assert.equal(team.observe().find((task) => task.id === 'c')?.blocked, true);
  team.call('right', 'claim', { task: 'b' });
  team.call('right', 'complete', { task: 'b' });
  assert.equal(team.observe().find((task) => task.id === 'c')?.blocked, false);
  assert.equal(team.call('writer', 'claim', { task: 'c' }).status, 'claimed');
});
