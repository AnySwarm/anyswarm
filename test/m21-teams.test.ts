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

test('a preview binds immutable sender content and recipient even if the caller mutates both displayed and stored mail', () => {
  for (const field of ['from', 'body'] as const) {
    const workspace = new TeamWorkspace({ lead: 'lead', members: ['reader'] });
    workspace.register(member);
    workspace.call('lead', 'send', { target: 'reader', body: 'authentic' });
    const preview = workspace.peek('reader');
    preview.messages[0][field] = 'changed';
    workspace.mailboxes.get('reader')![0][field] = 'changed';
    assert.throws(
      () => preview.receipt!.reserve(turn, { actor: 'reader', messages: preview.messages }),
      /prefix/,
    );
    assert.equal(workspace.pending.size, 0);
    assert.equal(workspace.consumed.get('reader'), 0);
  }
  const workspace = new TeamWorkspace({ lead: 'lead', members: ['reader'] });
  workspace.register(member);
  workspace.call('lead', 'send', { target: 'reader', body: 'authentic' });
  const preview = workspace.peek('reader');
  assert.throws(() => Object.assign(preview.receipt!.recipient, { id: 'someone-else' }));
  Object.assign(workspace.recipients.get('reader')!, { generation: 2 });
  assert.throws(
    () => preview.receipt!.reserve(turn, { actor: 'reader', messages: preview.messages }),
    /recipient/,
  );
  assert.equal(workspace.pending.size, 0);
});

test('role-specific tool declarations preserve the exact Teams names and controlled/live input schemas', () => {
  const controlled = teamsTrial({ lead: 'lead', members: ['reader'] });
  const live = teamsLiveTrial({ material: [] });
  const names = (tools: typeof controlled.roles.lead.tools) => tools.map((tool) => tool.name).sort();
  assert.deepEqual(names(controlled.roles.lead.tools), [
    'team_assign',
    'team_checkpoint',
    'team_create',
    'team_list',
    'team_send',
    'team_shutdown_request',
  ]);
  assert.deepEqual(names(controlled.roles.member.tools), [
    'team_checkpoint',
    'team_claim',
    'team_complete',
    'team_list',
    'team_send',
    'team_shutdown_response',
  ]);
  assert.deepEqual(names(live.roles.lead.tools), [
    'team_assign',
    'team_checkpoint',
    'team_create',
    'team_deliver',
    'team_list',
    'team_send',
  ]);
  assert.deepEqual(names(live.roles.member.tools), [
    'team_brief',
    'team_checkpoint',
    'team_claim',
    'team_complete',
    'team_list',
    'team_send',
  ]);
  const schema = (tools: typeof controlled.roles.lead.tools, name: string) =>
    JSON.parse(JSON.stringify(tools.find((tool) => tool.name === name)!.inputSchema));
  assert.deepEqual(schema(controlled.roles.lead.tools, 'team_create').properties.task, { type: 'object' });
  const task = schema(live.roles.lead.tools, 'team_create').properties.task;
  assert.deepEqual(task.required, ['id', 'depends']);
  assert.equal(task.additionalProperties, false);
  assert.deepEqual(schema(live.roles.member.tools, 'team_complete').properties.result.required, [
    'source',
    'notes',
  ]);
});

for (const create of [teamsTrial, teamsLiveTrial]) {
  test(
    create.name +
      ' retains the cancelled prefix when a debugger misses 1025 events and an old callback arrives',
    async (t) => {
      const { mkdtemp, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const { tmpdir } = await import('node:os');
      const directory = await mkdtemp(join(tmpdir(), 'm21-gap-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      const options = { directory, lead: 'lead', members: ['parser', 'reader', 'writer'], material: [] };
      const trial = create(options);
      assert.equal(
        trial.workspace.call('reader', 'send', { target: 'writer', body: 'private-marker' }).status,
        'sent',
      );
      const entered = Promise.withResolvers<void>();
      let held!: import('@anyswarm/core').Activation;
      let target!: import('@anyswarm/core').Agent;
      let late!: () => void;
      let old!: () => void;
      let emissions = 0;
      const executor = scriptExecutor(() => {});
      const dispatch = executor.dispatch.bind(executor);
      executor.dispatch = async (...args) => {
        const [turn, agent, cause] = args;
        const done = args[5];
        if (cause.kind !== 'change' && JSON.stringify(cause.value).includes('private-marker')) {
          held = turn;
          target = agent;
          late = () => done?.('settled');
          emissions++;
          entered.resolve();
          return 'accepted';
        }
        old = () => done?.('settled');
        return dispatch(...args);
      };
      const status = executor.status.bind(executor);
      executor.status = async (a) => (a.id === held?.id ? 'busy' : status(a));
      executor.interrupt = async () => 'stopped';
      const profile = { provider: localProvider(), executor, externalControl: true };
      let audit!: import('@anyswarm/core').Medium;
      const opened = Promise.withResolvers<import('@anyswarm/core').Controller>();
      const program: import('@anyswarm/core').Program<null> = {
        ...trial.program,
        async setup(s, input) {
          audit = await s.mount(
            'audit',
            { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['noise'] } },
            { requestId: 'audit' },
          );
          await trial.program.setup(s, input);
        },
        async controller(c, input) {
          opened.resolve(c);
          await trial.program.controller!(c, input);
        },
      };
      const run = await createHost({
        profiles: { lead: profile, member: profile },
        attached: trial.attached,
        window: 1024,
      }).start(program, null, { ...trial.limits, deadlineMs: 8000, turnMs: 6000 }, { requestId: 'gap' });
      t.after(async () => {
        await run.stop({ requestId: 'cleanup' });
      });
      await Promise.race([entered.promise, run.result().then(() => assert.fail('recipient did not enter'))]);
      const c = await opened.promise;
      const stale = await run.snapshot();
      for (let i = 0; i < 1025; i++)
        await c.readTopic(
          { medium: audit, topic: 'noise' },
          { after: 'beginning', limit: 1 },
          { requestId: 'noise-' + i },
        );
      await assert.rejects(run.watch(run.run, { after: stale.cursor })[Symbol.asyncIterator]().next(), {
        code: 'GAP',
      });
      const receipt = await run.interrupt(target, held, { requestId: 'interrupt' });
      assert.equal(receipt.status, 'confirmed');
      old();
      late();
      const r = await run.result();
      assert.equal(r.outcome, 'failed');
      assert.equal(emissions, 1);
      assert.equal(r.resources, 'released');
      assert.deepEqual(r.pendingDeliveries, [held.id]);
      const reopened = new TeamWorkspace(options);
      assert.equal(reopened.pending.get('writer')?.activation?.id, held.id);
      assert.equal(reopened.hasUnread('writer'), true);
    },
  );
}
