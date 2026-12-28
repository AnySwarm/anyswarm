import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runResearch, verifyResearch } from '../../../examples/swarm-program/expressiveness/research.js';

for(const years of [[2001],[2001,2001],[2001,1999]]) for(const permits of [1,2]) {
  test(`expressiveness Research delegates from evidence ${years} with ${permits} slots`, async()=>{
    const result=await runResearch(years,permits);
    assert.equal(result.report.outcome,'completed');
    assert.equal(result.children,years.length===1?1:years[0]===years[1]?2:3);
    assert.equal(result.year,2001);
    assert.equal(result.report.resources,'released');
    verifyResearch(result.calls, result.children);
    assert.throws(()=>verifyResearch(result.calls.filter(c=>c.op!=='inspect'),result.children), /inspected/);
  });
}
