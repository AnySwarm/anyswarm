import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLegion, verifyLegion } from '../../../examples/swarm-program/expressiveness/legion.js';

for (const withBoard of [false, true]) for (const permits of [1, 2]) {
  test(`expressiveness Legion has independent rounds with board=${withBoard}, permits=${permits}`, async () => {
    const result = await runLegion({ withBoard, maxConcurrent: permits });
    assert.equal(result.report.outcome, 'completed');
    assert.equal(result.report.resources, 'released');
    assert.equal(result.verdict, 'consistent');
    assert.equal(result.turns.length, 9);
    assert.equal(result.calls.filter(c => c.op === 'write').length, withBoard ? 6 : 0);
    assert.deepEqual(result.turns.filter(t => t.phase === 'final').map(t => t.value).sort((a,b)=>a-b),
      withBoard ? [13,13,13] : [5,10,13]);
    verifyLegion(result.turns, result.members, withBoard);
    assert.throws(() => verifyLegion([...result.turns, result.turns.at(-1)!], result.members, withBoard), /round count/);
    const peak = result.facts.reduce((s,f) => {
      if (f.kind === 'activation.dispatched') s.active++;
      if (f.kind === 'activation.settled') s.active--;
      s.peak = Math.max(s.peak,s.active); return s;
    }, {active:0,peak:0}).peak;
    assert.ok(peak <= permits);
  });
}

test('expressiveness lifecycle-only change enables continuation on the identical passive board',async()=>{
 const single=await runLegion({withBoard:true,maxConcurrent:2,loop:false});
 const loop=await runLegion({withBoard:true,maxConcurrent:2,loop:true});
 assert.equal(single.report.outcome,'cancelled');assert.equal(single.turns.length,3);
 assert.equal(loop.report.outcome,'completed');assert.equal(loop.turns.length,9);
 assert.equal(single.calls.filter(c=>c.op==='write').length,3);
 assert.equal(loop.calls.filter(c=>c.op==='write').length,6);
 for(const result of [single,loop])assert.equal(result.facts.filter(f=>f.kind.startsWith('subscription.')).length,0);
});
