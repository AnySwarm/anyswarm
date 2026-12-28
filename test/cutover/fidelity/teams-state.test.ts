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

test('attached endpoint commits operation receipts with durable state and never repeats a lost reply', async (t) => {
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { teamEndpoint } = await import(
    '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js'
  );
  const directory = mkdtempSync(join(tmpdir(), 'teams-receipts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { lead: 'leader', members: ['worker'], directory };
  const team = new TeamWorkspace(options);
  const endpoint = teamEndpoint(team, (subject) => (subject === 'principal' ? 'leader' : undefined), [
    'send',
    'list',
  ]);
  const action = {
    medium: { kind: 'medium' as const, run: 'run', id: 'team', generation: 1 },
    subject: 'principal',
    generation: 1,
    grantVersion: 1,
    operationId: 'send-once',
    attemptId: 'first',
    op: 'send',
    input: { target: 'worker', body: 'Private material' },
    signal: new AbortController().signal,
  };
  assert.equal((await endpoint.invoke(action)).effect, 'unverified');
  assert.equal(team.mailboxes.get('worker')?.length, 1);
  const snapshot = JSON.parse(readFileSync(join(directory, 'team-state.json'), 'utf8'));
  assert.equal(snapshot.receipts.length, 1);
  assert.equal(snapshot.mailboxes.find(([actor]: [string]) => actor === 'worker')[1].length, 1);
  // Simulate losing the first response, then reconnecting to the endpoint store.
  const reopened = new TeamWorkspace(options);
  const connection = teamEndpoint(reopened, (subject) => (subject === 'principal' ? 'leader' : 'worker'), [
    'send',
    'list',
    'checkpoint',
  ]);
  assert.equal((await connection.resolve!('send-once')).state, 'confirmed');
  assert.deepEqual(await connection.invoke({ ...action, attemptId: 'retry' }), {
    value: { status: 'sent', target: 'worker' },
    effect: 'unverified',
  });
  assert.equal(reopened.mailboxes.get('worker')?.length, 1);
  await assert.rejects(connection.invoke({ ...action, input: { target: 'worker', body: 'Changed' } }), {
    code: 'CONFLICT',
  });
  assert.equal((await connection.resolve!('unknown')).state, 'unknown');
  assert.equal(
    (await connection.invoke({ ...action, operationId: 'read', op: 'list', input: {} })).effect,
    'none',
  );
  const checkpoint = {
    ...action,
    subject: 'worker-principal',
    operationId: 'drain-once',
    op: 'checkpoint',
    input: {},
  };
  const drained = await connection.invoke(checkpoint);
  assert.equal((drained.value as { messages: unknown[] }).messages.length, 1);
  assert.deepEqual(await connection.invoke(checkpoint), drained, 'retry returns the original consumed boundary');
  assert.equal(reopened.hasUnread('worker'), false);
  assert.equal(new TeamWorkspace(options).hasUnread('worker'), false);
  await connection.disconnect();
  await assert.rejects(connection.invoke(action), { code: 'CLOSING' });
});

test('failed attached persistence rolls back tasks and does not claim an external receipt', async (t) => {
  const { mkdtempSync, rmSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { teamEndpoint } = await import(
    '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js'
  );
  const directory = mkdtempSync(join(tmpdir(), 'teams-failure-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const team = new TeamWorkspace({ lead: 'leader', members: ['worker'], directory });
  mkdirSync(join(directory, 'team-state.json'));
  const endpoint = teamEndpoint(team, () => 'leader', ['create']);
  await assert.rejects(
    endpoint.invoke({
      medium: { kind: 'medium', run: 'run', id: 'team', generation: 1 },
      subject: 'leader',
      generation: 1,
      grantVersion: 1,
      operationId: 'failed',
      attemptId: 'attempt',
      op: 'create',
      input: { task: { id: 'new-task' } },
      signal: new AbortController().signal,
    }),
  );
  assert.equal(team.tasks.length, 0);
  assert.equal((await endpoint.resolve!('failed')).state, 'unknown');
});
