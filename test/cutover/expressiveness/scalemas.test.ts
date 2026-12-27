import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runScaleMAS, verifyKnowledgeReuse } from '../../../examples/swarm-program/expressiveness/scalemas.js';

test('expressiveness ScaleMAS preserves anonymous, bounded results after original members retire', async () => {
  const result = await runScaleMAS();
  assert.equal(result.report.outcome,'completed');
  assert.equal(result.value,12);
  assert.equal(result.searchSize,8);
  assert.equal(result.report.resources,'released');
  assert.equal(result.verdict,'consistent');
  verifyKnowledgeReuse(result.calls);
  assert.throws(()=>verifyKnowledgeReuse(result.calls.filter(c=>c.op!=='visit')), /reference visit/);
  for(const call of result.calls.filter(c=>c.op==='search'||c.op==='visit'))
    assert.doesNotMatch(JSON.stringify(call.value), /"author"|"subject"/);
});
