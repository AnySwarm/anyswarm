import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVector } from '../../../benchmarks/fidelity/verify/compare.js';
import type { Case, Observation } from '../../../benchmarks/fidelity/model.js';

const vector = { name: 'idle', input: {}, checks: ['prompts', 'read'] };
const row: Case = {
  id: 'L04',
  source: 'loop',
  owner: 'Program',
  basis: 'upstream',
  vectors: [vector],
  faults: [],
};
const prompt = { agent: 'member-2', at: 60_000, round: 2, why: 'turn_end' };
const observed = (prompts: unknown[]): Observation[] => [
  { key: 'prompts', value: [{ at: 61_000, prompts }] },
  { key: 'read', value: 'publication-1', actor: 'member-2', generation: 2 },
];

test('the first difference is an actual action, not the subsequent observation tick', () => {
  const result = compareVector(row, vector, observed([]), observed([prompt]));
  assert.equal(result.length, 1);
  assert.equal(result[0].assertion, 'prompts');
  assert.equal(result[0].logicalMs, 60_000);
  assert.equal(result[0].actor, 'member-2');
  assert.equal(result[0].owner, 'Program');
  assert.equal(result[0].candidateEvent, 'candidate/L04/observations/idle.json#/events/0');
  assert.deepEqual(compareVector(row, vector, observed([]), observed([])), []);
});

test('a swapped identity or stale generation differs even for byte-identical content', () => {
  for (const changed of [{ actor: 'member-3' }, { generation: 1 }, { outcome: 'denied' }, { turn: 8 }]) {
    const next = observed([]);
    Object.assign(next[1], changed);
    assert.equal(compareVector(row, vector, observed([]), next)[0]?.assertion, 'read');
  }
});

test('numeric tolerances apply only to declared scores, not ordered IDs', () => {
  const numeric = { ...vector, numeric: ['read'] };
  const one = observed([]),
    two = observed([]);
  one[1].value = [0.4998];
  two[1].value = [0.4998 + 1e-10];
  assert.deepEqual(compareVector(row, numeric, one, two), []);
  assert.equal(compareVector(row, vector, one, two).length, 1);
  two[1].value = [0.4998 + 1e-5];
  assert.equal(compareVector(row, numeric, one, two).length, 1);
});
