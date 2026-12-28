import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyBaseline } from '../benchmarks/m21/baseline.js';

type Fixture = Parameters<typeof verifyBaseline>[1][number];
const load = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const baseline = await load('benchmarks/m21/baseline.json');
const current = (
  await Promise.all(
    (await readdir('benchmarks/fidelity/cases'))
      .filter((name) => /^[A-Z]\.json$/.test(name))
      .map((name) => load(join('benchmarks/fidelity/cases', name))),
  )
).flat();
for (const row of current)
  for (const vector of row.vectors)
    if (!('input' in vector)) vector.input = await load(join('benchmarks/fidelity/cases', vector.file));

test('P0 retains every frozen input, assertion and negative while allowing additional coverage', () => {
  assert.deepEqual(verifyBaseline(baseline, current), {
    ids: 74,
    vectors: 160,
    assertions: 539,
    negatives: 172,
  });
  const expanded = structuredClone(current);
  expanded[0].vectors.push({ name: 'new-local-boundary', input: {}, checks: ['new'], local: ['new'] });
  assert.deepEqual(verifyBaseline(baseline, expanded), verifyBaseline(baseline, current));
});

test('P0 rejects missing cases, altered input, absent assertions and diluted faults', () => {
  assert.throws(() => verifyBaseline(baseline, current.slice(1)), /Missing case/);
  for (const edit of [
    (row: Fixture) => {
      row.vectors[0].input = { changed: true };
    },
    (row: Fixture) => {
      row.vectors[0].checks.pop();
    },
    (row: Fixture) => {
      row.faults[0].value = { weakened: true };
    },
  ]) {
    const changed = structuredClone(current);
    edit(changed[0]);
    assert.throws(
      () => verifyBaseline(baseline, changed),
      /Changed input|Missing assertion|Changed negative/,
    );
  }
});

test('P0 pins the repaired baseline and preserves the known failing controls', () => {
  assert.equal(baseline.versions.repaired, '6413f45d959935ae15ee8b14c7b1c847ea05848c');
  assert.equal(baseline.versions.design, '8cfa53c372736c932e8a9f2be5875cc6a5c4b4f0');
  assert.equal(baseline.evidence.legacyL04.logicalMs, 60_000);
  assert.equal(baseline.evidence.legacyL04.verdict, 'FAIL');
  assert.equal(baseline.evidence.mergeReview.oldPassed, 1);
  assert.equal(baseline.evidence.mergeReview.newPassed, 8);
  assert.equal(baseline.programs.length, 7);
  assert.deepEqual(
    new Set(baseline.programs.map((p: { id: string }) => p.id)),
    new Set(['B', 'L', 'G', 'A', 'S', 'R', 'T']),
  );
  for (const program of baseline.programs) {
    assert.ok(program.entries.length && program.oracles.length && program.tools && program.boundary);
    assert.equal(program.result, 'PASS');
    assert.equal(program.cleanup, 'confirmed per captured Record and independent integration witnesses');
  }
});
