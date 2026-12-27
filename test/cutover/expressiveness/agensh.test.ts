import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgensh, verifyAgensh } from '../../../examples/swarm-program/expressiveness/agensh.js';

test('expressiveness Agensh keeps overlapping claims, negotiates and replaces a retired member', async()=>{
  const r=await runAgensh();
  assert.equal(r.report.outcome,'completed');
  assert.equal(r.report.resources,'released');
  assert.equal(r.value,2);
  assert.equal(r.staleRejected,true);
  assert.equal(r.newInbox,0);
  assert.equal(r.members.length,3);
  verifyAgensh(r.calls);
  assert.throws(()=>verifyAgensh(r.calls.filter(c=>c.op!=='inbox')),/negotiation/);
});
