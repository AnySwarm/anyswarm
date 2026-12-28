import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runClaimPolicies } from '../../../examples/swarm-program/expressiveness/claims.js';

test('expressiveness identical claim requests preserve 4/1/0 policies and later unblock one owner',async()=>{
 const r=await runClaimPolicies();
 assert.deepEqual(r.map(x=>x.first),[4,1,0]);
 assert.equal(r[2].afterReady,1);
 for(const x of r){assert.equal(x.report.resources,'released');assert.equal(x.verdict,'consistent');}
});
