import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { overlapProbe } from '../../../benchmarks/fidelity/candidate/agensh/overlap.js';
test('two separately authorized members can make overlapping claims and independently observe the collision', async () => {
  const work = await mkdtemp(join(tmpdir(), 'agensh-overlap-'));
  try {
    const result = await overlapProbe({
      id: 'A06',
      vector: 'overlap',
      input: { task: 'normalize' },
      work,
      seed: '01234567',
      variant: 'default',
    });
    assert.deepEqual(
      result.events.map((e) => e.value),
      [['worker1', 'worker2'], ['worker1', 'worker2'], 'tokenize'],
    );
    assert.equal(result.records?.length, 1);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
