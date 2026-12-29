import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { path, union, opportunity, burst, attribute, replay } from './causal.mjs';

const fixtures = JSON.parse(await readFile(new URL('./cases.json', import.meta.url), 'utf8'));
for (const [group, compute] of Object.entries({
  paths: path,
  intervals: union,
  opportunities: opportunity,
  bursts: burst,
})) {
  for (const row of fixtures[group])
    test('causal example ' + row.id, () => assert.deepEqual(compute(row), row.expected));
}

test('malformed timing, duplicate graph identities and unrelated graph cycles are invalid', () => {
  for (const steps of [
    [['a', -1, [], 0, 0]],
    [['a', 1, [], 0, 2]],
    [['a', NaN, [], 0, 0]],
    [
      ['a', 1, [], 0, 0],
      ['a', 1, [], 0, 0],
    ],
    [
      ['a', 1, [], 0, 0],
      ['b', 1, ['c'], 0, 0],
      ['c', 1, ['b'], 0, 0],
    ],
  ])
    assert.equal(path({ steps, target: 'a' }), 'INVALID');
  assert.equal(union({ spans: [[4, 3]] }), 'INVALID');
  assert.equal(union({ spans: [[0, Infinity]] }), 'INVALID');
  assert.deepEqual(opportunity({ ready: 4, observed: NaN, closed: 5, clockComparable: true, gap: false }), [
    'invalid',
    null,
  ]);
});

const selection = JSON.parse(await readFile(new URL('./replay-selection.json', import.meta.url), 'utf8'));
test('fixed independent branches reproduce both joins before one-factor replay', () => {
  const outcome = replay(selection);
  assert.equal(outcome.status, 'MATCHED');
  assert.deepEqual(
    [outcome.baselineEndMs, outcome.candidateEndMs, outcome.potentialSavingMs],
    [140, 130, 10],
  );
  assert.equal(outcome.naturalSamples, 0);
  assert.equal(outcome.modelRequests, 0);
});

test('replay refuses missing joins, wrong recipients, changed work and unsupported intervention', () => {
  for (const mutate of [
    (x: any) => {
      x.baseline.dependencies.pop();
    },
    (x: any) => {
      x.candidate.events[0].recipient = 'another-member';
    },
    (x: any) => {
      x.candidate.workload.pop();
    },
    (x: any) => {
      x.candidate.artifact.version = 'v2';
    },
    (x: any) => {
      x.change.cause = 'host.admission';
    },
    (x: any) => {
      x.baseline.events.find((e: { id: string }) => e.id === 'check-start').atMs = 131;
    },
    (x: any) => {
      x.candidate.nodes.find((n: { id: string }) => n.id === 'check').parents = ['wait'];
    },
    (x: any) => {
      x.baseline.nodes[0].from = 'missing';
    },
    (x: any) => {
      x.baseline.nodes[0] = null;
    },
    (x: any) => {
      x.candidate.artifact.content = '{"value":18}';
    },
  ]) {
    const changed = structuredClone(selection);
    mutate(changed);
    assert.notEqual(replay(changed).status, 'MATCHED');
  }
  assert.equal(replay({ ...selection, traffic: 'model' }).status, 'BLOCKED');
});

test('cached artifact pass flags cannot replace actual same-version checks', () => {
  const changed = structuredClone(selection);
  changed.baseline.artifact.checker.expected = { value: 18 };
  changed.baseline.artifact.passed = true;
  assert.equal(replay(changed).status, 'INVALID');
});

test('a historical selection requires exact source binding and remains a controlled replay', () => {
  const changed = structuredClone(selection);
  changed.origin = {
    kind: 'historical',
    datasetDigest: '0'.repeat(64),
    selectedEventIds: changed.baseline.events.map((e: { id: string }) => e.id),
  };
  assert.equal(replay(changed).status, 'INCONCLUSIVE');
});

test('only witnessed comparable boundary pairs receive a layer and a duration', () => {
  const pairs = [
    ['object.ready', 'policy.eligible', 'rule'],
    ['native.queued', 'native.begin', 'native.queue'],
    ['host.queued', 'host.accepted', 'host.admission'],
    ['service.begin', 'service.end', 'service'],
    ['recipient.presented', 'recipient.confirmed', 'recipient.confirmation'],
  ];
  for (const [fromKind, toKind, layer] of pairs) {
    const fields = {
      run: 'r',
      clock: 'host',
      agent: 'reader',
      generation: 2,
      activation: 't',
      operationId: 'call',
      object: 'message',
      version: '1',
      recipient: 'reader',
    };
    const from = { ...fields, id: 'a', kind: fromKind, atMs: 5 };
    const to = { ...fields, id: 'b', kind: toKind, atMs: 45 };
    assert.deepEqual(attribute({ from, to }), { state: 'known', layer, durationMs: 40 });
    assert.equal(attribute({ from: { ...from, clock: 'other' }, to }).state, 'unknown');
    assert.equal(attribute({ from: { ...from, operationId: undefined }, to }).state, 'unknown');
    assert.equal(attribute({ from: { ...from, generation: 1 }, to }).state, 'unknown');
    assert.equal(attribute({ from: { ...from, atMs: 46 }, to }).state, 'invalid');
    assert.equal(attribute({ from, to, gap: true }).state, 'unknown');
  }
  assert.equal(
    attribute({
      from: { id: 'a', clock: 'h', run: 'r', atMs: 0, kind: 'arbitrary' },
      to: { id: 'b', clock: 'h', run: 'r', atMs: 40, kind: 'success' },
    }).state,
    'unknown',
  );
  assert.deepEqual(burst({ stream: ['list', 'list'], ioComplete: false }), [2, null]);
});

test('source-bound replay rejects tampering and cross-Run joins', async () => {
  const { digest } = await import('./causal.mjs');
  const changed = structuredClone(selection);
  const events = structuredClone(changed.baseline.events);
  changed.origin = {
    kind: 'historical',
    datasetDigest: digest(events),
    selectedEventIds: events.map((e: { id: string }) => e.id),
  };
  assert.equal(replay(changed, { events }).status, 'MATCHED');
  const corrupted = structuredClone(events);
  corrupted[0].atMs = 1;
  assert.equal(replay(changed, { events: corrupted }).status, 'INCONCLUSIVE');
  const joined = structuredClone(selection);
  joined.baseline.events.find((e: { id: string }) => e.id === 'other-start').run = 'another-run';
  joined.baseline.events.find((e: { id: string }) => e.id === 'other-end').run = 'another-run';
  assert.equal(replay(joined).status, 'INCONCLUSIVE');
});
