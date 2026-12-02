import assert from 'node:assert/strict';
import { checkBudget, frontierBudget } from '../examples/autoresearch/config.js';
import { test } from 'node:test';
import { frontierTrainEvaluation } from '../examples/autoresearch/demo.js';
import { frontierSubmission } from '../examples/autoresearch/frontiercs2.js';

test('FrontierCS-2 receives a deterministic tar containing only payload/solution.patch', async () => {
  const patch = Buffer.from('diff --git a/include/a.h b/include/a.h\n');
  const archive = frontierSubmission(patch);
  assert.equal(archive.subarray(0, 100).toString().replace(/\0.*$/s, ''), 'payload/solution.patch');
  assert.equal(Number.parseInt(archive.subarray(124, 135).toString(), 8), patch.length);
  assert.deepEqual(archive.subarray(512, 512 + patch.length), patch);
  assert.deepEqual(archive, frontierSubmission(patch));
  assert.throws(() => frontierSubmission(Buffer.alloc(1024 * 1024)), /submission limit/);
});

test('FrontierCS-2 construction failure scores zero even without a rejection field', () => {
  assert.equal(frontierTrainEvaluation({ raw_score: 0, score_unbounded: 0 }).valid, false);
  assert.equal(frontierTrainEvaluation({ raw_score: 35.2, rejected: true }).valid, false);
  assert.equal(frontierTrainEvaluation({ raw_score: 35.2 }).valid, true);
});

test('FrontierCS-2 uses a time and train budget without capping model requests', () => {
  assert.deepEqual(frontierBudget(), { workers: 4, workMs: 720_000, maxEvaluations: 8 });
  assert.deepEqual(frontierBudget({ workers: 4, workMs: 720_000, maxEvaluations: 8, maxModelRequests: 96 }),
    { workers: 4, workMs: 720_000, maxEvaluations: 8 });
  assert.equal(checkBudget({ workers: 1, workMs: 10_000, maxEvaluations: 1, maxModelRequests: 2 }).maxModelRequests, 2);
});
