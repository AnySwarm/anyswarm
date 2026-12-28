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
  assert.equal(team.call('writer', 'complete', { task: 'c' }).code, 'NOT_OWNER');
  assert.equal(team.call('left', 'assign', { task: 'c', actor: 'left' }).code, 'DENIED');
  assert.equal(team.call('left', 'claim', { task: 'a' }).status, 'claimed');
  assert.equal(team.call('right', 'claim', { task: 'a' }).status, 'rejected');
  team.call('left', 'complete', { task: 'a' });
  assert.equal(team.observe().find((task) => task.id === 'c')?.blocked, true);
  team.call('right', 'claim', { task: 'b' });
  team.call('right', 'complete', { task: 'b' });
  assert.equal(team.observe().find((task) => task.id === 'c')?.blocked, false);
  assert.equal(team.call('writer', 'claim', { task: 'c' }).status, 'claimed');
});

test('shutdown requires a pending Lead request and a boolean member decision', () => {
  const team = new TeamWorkspace({ lead: 'leader', members: ['worker'] });
  assert.equal(team.call('worker', 'shutdown_response', { approve: true }).code, 'NO_SHUTDOWN_REQUEST');
  assert.equal(team.call('worker', 'shutdown_request', { target: 'leader' }).code, 'DENIED');
  assert.equal(team.call('leader', 'shutdown_request', { target: 'leader' }).code, 'INVALID_RECIPIENT');
  assert.equal(team.call('leader', 'shutdown_request', { target: 'worker' }).status, 'sent');
  assert.equal(team.call('worker', 'shutdown_response', { approve: 'yes' }).code, 'INVALID_INPUT');
  team.failWrites = true;
  assert.equal(team.call('worker', 'shutdown_response', { approve: true }).code, 'MAILBOX_WRITE_FAILED');
  assert.equal(team.pendingShutdown.has('worker'), true);
  assert.equal(team.approvedShutdown.has('worker'), false);
  team.failWrites = false;
  assert.equal(team.call('worker', 'shutdown_response', { approve: false, reason: 'Working' }).approved, false);
  assert.equal(team.call('worker', 'shutdown_response', { approve: true }).code, 'NO_SHUTDOWN_REQUEST');
});

test('malformed team inputs reject without throwing or mutating state', () => {
  const team = new TeamWorkspace({ lead: 'leader', members: ['worker'] });
  for (const input of [
    null,
    [],
    'bad',
    42,
    { task: null },
    { task: { id: 'bad', depends: 'x' } },
    { task: { id: 'bad', depends: [3] } },
  ])
    assert.equal(team.call('leader', 'create', input).status, 'rejected');
  assert.equal(team.tasks.length, 0);
  assert.equal(team.call('worker', 'send', { target: 'leader' }).code, 'INVALID_INPUT');
  assert.equal(team.call('leader', 'claim', { task: 'missing' }).code, 'DENIED');
});
