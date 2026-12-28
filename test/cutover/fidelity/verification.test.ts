import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkSpec, registry, specFile, checkDefinition } from '../../../benchmarks/fidelity/registry.js';
import { roster, stimulus } from '../../../benchmarks/fidelity/model.js';
import { inject } from '../../../benchmarks/fidelity/verify/mutation.js';
import { witness } from '../../../benchmarks/fidelity/verify/witness.js';
import { environment } from '../../../benchmarks/fidelity/provision.js';

test('every agreed behavior has a driver, declaration, assertions and targeted counterexample', async () => {
  const table = await registry();
  await checkSpec(specFile, table);
  assert.equal(table.size, 74);
  assert.equal((await readFile(specFile, 'utf8')).includes('**X01'), true);
  for (const id of roster) {
    const item = table.get(id)!;
    assert.throws(() => checkDefinition({ ...item, faults: [] }));
    assert.throws(() => checkDefinition({ ...item, vectors: [...item.vectors, item.vectors[0]] }));
  }
  table.delete('A03');
  await assert.rejects(checkSpec(specFile, table), /Missing A03/);
});

test('a private fragment is reproducible, variable by seed and distinct per member', async () => {
  const row = (await registry()).get('B03')!,
    vector = row.vectors[0];
  const first = stimulus(row, vector, 'aaaabbbb'),
    next = stimulus(row, vector, 'aaaabbba');
  assert.equal(new Set(first.input.fragments).size, 4);
  assert.deepEqual(first, stimulus(row, vector, 'aaaabbbb'));
  assert.notDeepEqual(first.input, next.input);
  assert.equal(environment('/tmp', 'candidate').OPENAI_API_KEY, undefined);
});

test('changing actual retrieval intervals breaks a claim of parallel execution', async () => {
  const row = (await registry()).get('R03')!,
    v = row.vectors.find((v) => v.name === 'two_workers')!;
  const raw = {
    retrieval: ['request', 'response'].flatMap((phase, i) =>
      ['a', 'b'].map((actor, j) => ({
        actor,
        phase,
        source: actor,
        at: i * 10 + j + 1,
      })),
    ),
  };
  const sample = { raw, events: [{ key: 'parallel', value: { peakInFlight: 2 } }] };
  witness(row.id, v, v.input, sample);
  const fault = row.faults.find((f) => f.raw)!;
  const changed = inject(raw, fault) as typeof raw;
  assert.throws(() => witness(row.id, v, v.input, { ...sample, raw: changed }), /parallel/);
  assert.equal(raw.retrieval[2].at, 11);
  assert.throws(() => inject(raw, { ...fault, path: ['retrieval', 999, 'at'] }));
});
