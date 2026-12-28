import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { bound, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { researchTrial } from '../../../examples/swarm-program/expressiveness/reference/research/program.js';
test('Research shared adapter rolls back a real staged write, retries same identity, and never duplicates on replay', async () => {
  const trial = researchTrial({
    question: 'probe',
    documents: { left: ['Opened in 1998.'] },
    members: ['lead'],
  });
  const base = trial.managed.research;
  let injected = false,
    ran = false;
  const managed: ManagedDefinition = {
    ...base,
    run(tx, action) {
      const value = base.run(tx, action);
      if (action.op === 'plan' && !injected) {
        injected = true;
        assert.ok(tx.get('workspace'));
        throw Object.assign(Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
      }
      return value;
    },
  };
  const executor = scriptExecutor(async (port) => {
    const medium = await bound(port, 'research'),
      args = { views: [{ view: 'archive', source: 'left' }] },
      req = request('same-plan');
    await assert.rejects(port.invoke(medium, 'plan', args, req), { code: 'UNAVAILABLE' });
    assert.deepEqual(trial.workspace.plan, []);
    assert.equal(trial.workspace.calls.filter((x) => x.op === 'plan').length, 0);
    const retried = await port.invoke(medium, 'plan', args, req);
    assert.equal(trial.workspace.plan.length, 1);
    assert.equal(trial.workspace.calls.filter((x) => x.op === 'plan').length, 1);
    const replay = await port.invoke(medium, 'plan', args, req);
    assert.equal(retried.operationId, replay.operationId);
    assert.equal(trial.workspace.calls.filter((x) => x.op === 'plan').length, 1);
    const before = structuredClone(trial.workspace.plan);
    const rejected = await port.invoke(
      medium,
      'assign',
      { child: 'unknown', document: 'left' },
      request('reject'),
    );
    assert.equal((rejected.value as any).status, 'rejected');
    assert.deepEqual(trial.workspace.plan, before);
    assert.deepEqual(trial.workspace.allocations, {});
    ran = true;
  });
  const host = createHost({
    managed: { research: managed },
    profiles: { lead: { provider: localProvider(), executor } },
  });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 5000, deadlineMs: 10000 },
    request('transaction'),
  );
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(ran, true);
});
