import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost, openRecord } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { longTrial } from '../../../examples/swarm-program/expressiveness/live/continuous.js';
import type { AgentPort, Json } from '@anyswarm/core/build';

const input = (port: AgentPort) => {
  assert.notEqual(port.cause.kind, 'change');
  return (port.cause as { value: Record<string, Json> }).value;
};

test('Legion continues one member while another works, and closes with one final per member', async () => {
  const release = Promise.withResolvers<void>();
  const rounds = new Map<string, string[]>();
  let slow: string | undefined;
  let overlap = false;
  const trial = longTrial('legion', () => rounds.size === 4 && [...rounds.values()].every(v => v.length >= 2) ? 1000 : 900000);
  const executor = scriptExecutor(async port => {
    const id = port.self.id;
    const seen = rounds.get(id) ?? [];
    const turn = input(port);
    seen.push(String(turn.phase));
    rounds.set(id, seen);
    if (!slow) { slow = id; await release.promise; }
    if (seen.length === 2 && id !== slow) { overlap = true; release.resolve(); }
    if (turn.phase === 'final') assert.ok([...rounds.values()].every(v => v.length >= 2));
  });
  const host = createHost({ profiles: { peer: { provider: localProvider(), executor } }, managed: trial.managed });
  const handle = await host.start(trial.program, null, { ...trial.limits, turnMs: 1500, deadlineMs: 4000 }, {requestId:'loop'});
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.equal(rounds.size, 4);
  assert.ok(overlap);
  for (const phases of rounds.values()) {
    assert.equal(phases.at(-1), 'final');
    assert.ok(phases.length >= 3 && phases.slice(0,-1).every(p => p === 'work'));
  }
  assert.equal(openRecord(await handle.exportRecord()).verify().verdict, 'consistent');
});

test('Agensh replenishes a single voluntary retirement, preserving the other active members', async () => {
  const fresh = Promise.withResolvers<void>();
  let retired: string | undefined;
  let replacement: string | undefined;
  const people = new Set<string>();
  const trial = longTrial('agensh', () => replacement ? 1000 : 800000);
  const executor = scriptExecutor(async port => {
    const data = input(port);
    const actor = port.self.id;
    people.add(actor);
    if (!retired) {
      retired = actor;
      const [{ medium }] = await port.bindings();
      const checkpoint = 'f'.repeat(40);
      await port.invoke(medium, 'publish', { commit: checkpoint, summary: 'integrated' }, { requestId: 'publish' });
      await port.invoke(medium, 'retire', { checkpoint, reason: 'ready to hand over' }, { requestId: 'retire' });
    } else if (data.phase === 'work' && data.newcomer) {
      replacement = actor;
      const [{ medium }] = await port.bindings();
      const { value } = await port.invoke(medium, 'inbox', {}, { requestId: 'first-inbox' });
      assert.deepEqual(value, []);
      fresh.resolve();
    } else await fresh.promise;
  });
  const host = createHost({ profiles: { peer: { provider: localProvider(), executor } }, managed: trial.managed });
  const handle = await host.start(trial.program, null, { ...trial.limits, turnMs: 1500, deadlineMs: 4000 }, {requestId:'handoff'});
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.notEqual(retired, replacement);
  assert.equal(people.size, 5);
  const facts = [...openRecord(await handle.exportRecord()).history()];
  const freed = facts.findIndex(f => f.kind === 'resource.released' && f.subject?.id === retired);
  const joined = facts.findIndex(f => f.kind === 'agent.ready' && f.subject?.id === replacement);
  assert.ok(freed >= 0 && freed < joined);
  assert.equal(facts.filter(f => f.kind === 'resource.released').length, 5);
});

test('a failed work turn gets fresh input in the same session and cannot extend the final window', async () => {
  const progress = new Set<string>();
  const interrupted: string[] = [];
  const finals = new Set<string>();
  let first: string | undefined;
  const trial = longTrial('legion', () => progress.size === 4 ? 1000 : 900000);
  const executor = scriptExecutor(async port => {
    const turn = input(port);
    if (!first) { first = port.self.id; throw new Error('Transport closed'); }
    if (turn.interrupted) interrupted.push(port.self.id);
    if (turn.phase === 'final') finals.add(port.self.id);
    else progress.add(port.self.id);
  });
  const host = createHost({ profiles: { peer: { provider: localProvider(), executor } }, managed: trial.managed });
  const handle = await host.start(trial.program, null,
    { ...trial.limits, turnMs: 1500, deadlineMs: 4000 }, { requestId: 'interrupted' });
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.deepEqual(interrupted, [first]);
  assert.equal(finals.size, 4);
  assert.equal(report.resources, 'released');
  const trail = [...openRecord(await handle.exportRecord()).history()];
  assert.equal(trail.filter(f => f.kind === 'activation.failed').length, 1);
});
