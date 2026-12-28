import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost } from '@anyswarm/core/run';
import { localProvider, type Executor } from '@anyswarm/core/adapters';
import type { Activation, Agent } from '@anyswarm/core/build';
import { request } from '../../../examples/swarm-program/expressiveness/common.js';
import { researchLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/research/live.js';
test('Research confirmed cancellation cannot leave a busy member or claim successful delivery', async () => {
  const trial = researchLiveTrial({
    question: 'probe',
    documents: { left: ['1998'], right: ['2001'] },
    views: [],
    authority: 'left',
  });
  const dispatched = Promise.withResolvers<void>();
  let lead: Agent | undefined, turn: Activation | undefined;
  const executor: Executor = {
    async open() {
      return { instance: 'controlled-cancellation', capabilities: [] };
    },
    async dispatch() {
      dispatched.resolve();
      return 'accepted';
    },
    async status() {
      return 'busy';
    },
    async interrupt() {
      return 'stopped';
    },
    async stop() {
      return 'stopped';
    },
  };
  const program = {
    ...trial.program,
    async setup(s: Parameters<typeof trial.program.setup>[0], input: null) {
      await trial.program.setup(
        {
          ...s,
          async spawn(spec, req) {
            const agent = await s.spawn(spec, req);
            if (spec.name === 'lead') lead = agent;
            return agent;
          },
          async activate(agent, input, req) {
            const activation = await s.activate(agent, input, req);
            if (agent.id === lead?.id) turn = activation;
            return activation;
          },
        },
        input,
      );
    },
  };
  const profile = { provider: localProvider(), executor, externalControl: true };
  const host = createHost({
    managed: trial.managed,
    profiles: { lead: profile, researcher: profile, citation: profile },
  });
  const handle = await host.start(
    program,
    null,
    { ...trial.limits, turnMs: 5000, deadlineMs: 10000 },
    request('cancel-run'),
  );
  await dispatched.promise;
  const stopped = await handle.interrupt(lead!, turn!, request('cancel-lead'));
  assert.equal(stopped.execution, 'stopped');
  const report = await handle.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
  assert.equal(trial.workspace.final, undefined);
});
