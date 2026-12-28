import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TeamWorkspace } from '../examples/swarm-program/expressiveness/reference/teams/workspace.js';
import type { Member, Turn } from '@anyswarm/core/build';

const member: Member = { kind: 'agent', id: 'reader-id', run: 'run', generation: 1, name: 'reader' };
const turn: Turn = { kind: 'activation', id: 'delivery-turn', run: 'run', generation: 1, initial: false };
test('a mailbox preview consumes only its reserved prefix after the exact recipient turn settles', () => {
  const workspace = new TeamWorkspace({ lead: 'lead', members: ['reader'] });
  workspace.register(member);
  workspace.call('lead', 'send', { target: 'reader', body: 'first' });
  const preview = workspace.peek('reader');
  assert.deepEqual(
    preview.messages.map((m) => m.body),
    ['first'],
  );
  assert.equal(workspace.hasUnread('reader'), true);
  preview.receipt!.reserve(turn, { actor: 'reader', messages: preview.messages });
  workspace.call('lead', 'send', { target: 'reader', body: 'later' });
  assert.throws(() => preview.receipt!.settled({ ...turn, id: 'other' }));
  assert.equal(workspace.hasUnread('reader'), true);
  preview.receipt!.settled(turn);
  assert.deepEqual(
    workspace.peek('reader').messages.map((m) => m.body),
    ['later'],
  );
});

import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { teamsTrial } from '../examples/swarm-program/expressiveness/reference/teams/program.js';
import { teamsLiveTrial } from '../examples/swarm-program/expressiveness/reference/teams/live.js';
import { setImmediate as drain } from 'node:timers/promises';

for (const fail of [false, true])
  test(
    'busy checkpoint preserves unread mail until its actual turn ' +
      (fail ? 'fails without consumption' : 'settles'),
    async (t) => {
      const trial = teamsTrial({ lead: 'lead', members: ['reader'] });
      const mailed = Promise.withResolvers<void>(),
        checkpoint = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      const profile = {
        provider: localProvider(),
        executor: scriptExecutor(async (port) => {
          const binding = (await port.bindings()).find((row) => row.name === 'team')!;
          if (port.self.id === trial.agents.get('lead')!.id) {
            await port.invoke(
              binding.medium,
              'send',
              { target: 'reader', body: 'actual-private-mail' },
              { requestId: 'send' },
            );
            mailed.resolve();
            return;
          }
          await mailed.promise;
          await assert.rejects(
            port.invoke(binding.medium, 'create', { task: { id: 'forbidden' } }, { requestId: 'escalate' }),
            { code: 'DENIED' },
          );
          const result = await port.invoke(
            binding.medium,
            'checkpoint',
            { toolResult: { text: 'tool result' } },
            { requestId: 'checkpoint' },
          );
          assert.deepEqual(
            (result.value as { messages: { body: string }[] }).messages.map((m) => m.body),
            ['actual-private-mail'],
          );
          checkpoint.resolve();
          await release.promise;
          if (fail) throw Error('controlled client failed after receiving tool result');
        }),
      };
      const handle = await createHost({
        profiles: { lead: profile, member: profile },
        attached: trial.attached,
      }).start(
        trial.program,
        null,
        { ...trial.limits, deadlineMs: 3000, turnMs: 2000 },
        { requestId: 'checkpoint-run' },
      );
      t.after(() => handle.stop({ requestId: 'cleanup' }));
      await checkpoint.promise;
      assert.equal(trial.workspace.hasUnread('reader'), true);
      assert.equal(trial.workspace.pending.size, 1);
      release.resolve();
      if (fail) {
        const report = await handle.result();
        assert.equal(report.outcome, 'failed');
        assert.equal(trial.workspace.hasUnread('reader'), true);
        assert.equal(trial.workspace.pending.size, 1);
      } else {
        for (let i = 0; i < 50 && trial.workspace.hasUnread('reader'); i++) await drain();
        assert.equal(trial.workspace.hasUnread('reader'), false);
        assert.equal(trial.workspace.pending.size, 0);
      }
    },
  );

test('live roster and task IDs reject ambiguous identities before allocating resources', () => {
  assert.throws(() => teamsLiveTrial({ lead: 'lead', members: ['a', 'a', 'b'], material: [] }), /unique/);
  assert.throws(() => teamsLiveTrial({ lead: 'lead', members: ['lead', 'a', 'b'], material: [] }), /unique/);
  assert.throws(() => teamsLiveTrial({ taskNames: ['a', 'a', 'b'], material: [] }), /distinct/);
});

import { teamEndpoint } from '../examples/swarm-program/expressiveness/reference/teams/workspace.js';
test('shutdown approval uses trusted turn context and rejects a stale recipient generation', async () => {
  const workspace = new TeamWorkspace({ lead: 'lead', members: ['reader'] });
  workspace.register(member);
  workspace.call('lead', 'shutdown_request', { target: 'reader' });
  const endpoint = teamEndpoint(workspace, () => 'reader', ['shutdown_response']);
  const action = {
    medium: { kind: 'medium' as const, id: 'team', run: 'run', generation: 1 },
    subject: member.id,
    generation: 1,
    grantVersion: 1,
    operationId: 'decision',
    attemptId: 'first',
    op: 'shutdown_response',
    input: { approve: true, activation: 'forged-turn' },
    signal: new AbortController().signal,
    activation: turn,
  };
  await assert.rejects(endpoint.invoke({ ...action, generation: 2 }), { code: 'DENIED' });
  await endpoint.invoke(action);
  assert.equal(workspace.shutdownSettlements.get('reader'), 'delivery-turn');
});

test('checkpoint reply replay retains its exact prefix and another turn cannot advance the pending cursor', async () => {
  const workspace = new TeamWorkspace({ lead: 'lead', members: ['reader'] });
  workspace.register(member);
  workspace.call('lead', 'send', { target: 'reader', body: 'first-prefix' });
  const endpoint = teamEndpoint(workspace, () => 'reader', ['checkpoint']);
  const action = {
    medium: { kind: 'medium' as const, id: 'team', run: 'run', generation: 1 },
    subject: member.id,
    generation: 1,
    grantVersion: 1,
    operationId: 'checkpoint-first',
    attemptId: 'first',
    op: 'checkpoint',
    input: {},
    signal: new AbortController().signal,
    activation: turn,
  };
  const first = await endpoint.invoke(action);
  workspace.call('lead', 'send', { target: 'reader', body: 'arrived-later' });
  assert.deepEqual(await endpoint.invoke({ ...action, attemptId: 'replay-after-lost-reply' }), first);
  const other = { ...turn, id: 'another-turn' };
  const second = await endpoint.invoke({ ...action, activation: other, operationId: 'other-checkpoint' });
  assert.deepEqual((second.value as { messages: unknown[] }).messages, []);
  workspace.confirmCheckpoint('reader', other, 'settled');
  assert.equal(workspace.hasUnread('reader'), true);
  workspace.confirmCheckpoint('reader', turn, 'settled');
  assert.deepEqual(
    workspace.peek('reader').messages.map((message) => message.body),
    ['arrived-later'],
  );
});
