import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAgensh } from '../../../benchmarks/fidelity/verify/agensh.js';
import type { Captured } from '../../../benchmarks/fidelity/process.js';
import type { Vector } from '../../../benchmarks/fidelity/model.js';
const marker = '0123456789abcdef0123456789abcdef';
function failed(id: string, input: Record<string, unknown>, raw: Record<string, unknown>) {
  const failures: string[] = [];
  verifyAgensh(id, {} as Vector, input, { events: [], raw } as Captured, (ok, key) => {
    if (!ok) failures.push(key);
  });
  return failures;
}
function history() {
  const messages = Array.from({ length: 33 }, (_, i) => ({
    id: String(i + 1),
    text: i === 0 ? marker : 'message',
  }));
  const recovered = 'HISTORY_' + Buffer.from(JSON.stringify(messages)).toString('base64');
  const inline = JSON.stringify({ actor: 'worker2', inline: messages.slice(1) });
  const run = {
    missing: false,
    inputs: [{ input: inline }, { input: recovered }],
    native: [{ type: 'session' }],
    report: { resources: 'released' },
    proof: { networkRemoved: true },
  };
  return {
    marker,
    runs: [run, { ...run, missing: true, inputs: [{ input: inline }, { input: 'ENOENT' }] }],
    deniedHistory: true,
  };
}
function handover() {
  return {
    autonomous: true,
    publicRows: [
      { kind: 'member.created', slot: 'team-worker1', generation: 1, member: 'old', account: 'old', at: 1 },
      {
        kind: 'member.created',
        slot: 'team-worker2',
        generation: 1,
        member: 'second',
        account: 'second',
        at: 1,
      },
      {
        kind: 'member.created',
        slot: 'team-worker3',
        generation: 1,
        member: 'third',
        account: 'third',
        at: 1,
      },
      {
        kind: 'member.created',
        slot: 'team-worker4',
        generation: 1,
        member: 'fourth',
        account: 'fourth',
        at: 1,
      },
      { kind: 'member.created', slot: 'team-worker1', generation: 2, member: 'new', account: 'new', at: 5 },
      { kind: 'member.replaced', slot: 'team-worker1', at: 5 },
      { kind: 'slot.closed', slot: 'team-worker2', at: 11 },
    ],
    ledger: [
      { kind: 'resource.stop', agent: 'old', result: 'stopped', at: 3 },
      { kind: 'resource.release', agent: 'old', result: 'released', at: 4 },
    ],
    requests: [{ input: 'original kickoff' }, { input: 'publicsha FETCHED_OBJECT' }, { input: 'new commit' }],
    allRequests: [{ account: 'team-worker1', body: { input: 'PRIVATE_ONLY_' + marker } }],
    contribution: 'publicsha',
    landed: 'newsha',
    privateContextAbsent: true,
    sessions: Array.from({ length: 5 }, () => ({ resumed: false })),
    servicesReleased: true,
    resources: { servicesRemoved: true },
    clock: { cutoff: 10 },
    ablation: { before: '<B>X</B>', after: '**x**', ablated: '<B>X</B>' },
  };
}
test('A05 requires recovered history in recipient native input and denial without delivery', () => {
  const raw = history();
  assert.deepEqual(failed('A05', { count: 33 }, raw), []);
  raw.runs[0].inputs.splice(1, 1);
  assert.ok(failed('A05', { count: 33 }, raw).includes('history'));
  const leaked = history();
  leaked.runs[1].inputs = leaked.runs[0].inputs;
  assert.ok(failed('A05', { count: 33 }, leaked).includes('history'));
});
test('A16 rejects unconfirmed retirement, premature replacement and copied private context', () => {
  const raw = handover();
  assert.deepEqual(failed('A16', { probeText: '<B>X</B>' }, raw), []);
  raw.ledger = [];
  assert.ok(failed('A16', { probeText: '<B>X</B>' }, raw).includes('newMemberRead'));
  const early = handover();
  early.publicRows[4].at = 2;
  assert.ok(failed('A16', { probeText: '<B>X</B>' }, early).includes('newMemberRead'));
  const leak = handover();
  leak.requests[1].input += ' ' + marker;
  assert.ok(failed('A16', { probeText: '<B>X</B>' }, leak).includes('newMemberRead'));
});

test('malformed history runs cannot disappear from the recipient proof', () => {
  const sample = history();
  assert.throws(
    () => failed('A05', { count: 33 }, { ...sample, runs: [...sample.runs, null] }),
    /Missing independent raw evidence/,
  );
});
