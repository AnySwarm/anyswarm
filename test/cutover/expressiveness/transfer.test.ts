import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost, openRecord } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { handoverTrial, lockRecoveryTrial } from '../../../examples/swarm-program/expressiveness/live/team.js';

test('late delivery test retires a real writer before invoking the stale port probe', async () => {
  let first = '';
  let old = '';
  let successor = '';
  const waiting = Promise.withResolvers<void>();
  let attempt!: () => Promise<unknown>;
  const trial = handoverTrial(async (retired, fresh) => {
    assert.equal(retired.id, first);
    old = retired.id;
    successor = fresh.id;
    await assert.rejects(attempt());
    waiting.resolve();
  });
  const executor = scriptExecutor(async port => {
    const [{ medium }] = await port.bindings();
    const commit = (first ? '2' : '1').repeat(40);
    if (!first) {
      first = port.self.id;
      attempt = () => port.invoke(medium, 'claim', { task: 'late' }, { requestId: 'late' });
      await port.invoke(medium, 'publish', { commit, summary: 'integrated' }, { requestId: 'pub' });
      await port.invoke(medium, 'retire', { checkpoint: commit, reason: 'ready' }, { requestId: 'retire' });
    } else {
      await waiting.promise;
      await port.invoke(medium, 'publish', { commit, summary: 'integrated' }, { requestId: 'pub' });
    }
  });
  const handle = await createHost({ managed: trial.managed, profiles: { peer: { executor, provider: localProvider() } } })
    .start(trial.program, null, { ...trial.limits, deadlineMs: 5000, turnMs: 1000 }, { requestId: 'start' });
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  const facts = [...openRecord(await handle.exportRecord()).history()];
  const release = facts.findIndex(f => f.kind === 'resource.released' && f.subject?.id === old);
  assert.ok(release >= 0 && release < facts.findIndex(f => f.kind === 'agent.ready' && f.subject?.id === successor));
});

test('recovery after forced retirement waits for positive evidence that the old writer stopped', async () => {
  const claimed = Promise.withResolvers<string>();
  const reclaimed = Promise.withResolvers<void>();
  let writer = '';
  let stopped = false;
  const trial = lockRecoveryTrial(claimed.promise, async owner => {
    assert.equal(owner.id, writer);
    assert.ok(stopped);
    reclaimed.resolve();
  });
  const executor = scriptExecutor(async (port, signal) => {
    if (writer) return reclaimed.promise;
    writer = port.self.id;
    claimed.resolve(writer);
    await new Promise<void>(resolve => signal.addEventListener('abort', () => { stopped = true; resolve(); }, { once: true }));
  });
  const handle = await createHost({ profiles: { peer: { executor, provider: localProvider() } } }).start(trial.program,
    null, { ...trial.limits, deadlineMs: 5000, turnMs: 1000 }, { requestId: 'lock' });
  assert.equal((await handle.result()).outcome, 'completed');
  assert.ok(stopped);
});
