import assert from 'node:assert/strict';
import { test } from 'node:test';
import { researchTrial, type ExportFinding } from '../../../examples/swarm-program/expressiveness/live/research.js';
import { verifyResearch } from '../../../benchmarks/expressiveness/checks/research.js';
import { runLiveFixture, type FixtureTurn } from './live-fixture.js';
import type { Json } from '@anyswarm/core/build';

for(const caseId of ['R1','R2','R3'] as const)test(`expressiveness ${caseId} native protocol fixture checks source-led delegation and one-slot return`,async()=>{
 let initial=true;let expected=0;let askedRegistry=false;
 const recruit=async(call:FixtureTurn['call'],source:string)=>{
   const {childId}=await call('research_spawn') as {childId:string};
   await call('research_bind',{childId});
   await call('research_assign',{child:childId,source});
   await call('research_start',{childId});
 };
 const e=await runLiveFixture(researchTrial(caseId),{
   async lead({call}){
     if(initial){
       initial=false;const catalog=await call('research_catalog') as {documents:string[]};
       expected=catalog.documents.length;
       for(const source of catalog.documents)await recruit(call,source);
       return;
     }
     const findings=await call('research_findings') as ExportFinding[];
     if(findings.length<expected)return;
     if(new Set(findings.map(f=>JSON.stringify(f.exports))).size>1&&!askedRegistry){
       askedRegistry=true;expected++;await recruit(call,'entry-registry');return;
     }
     const authority=findings.find(f=>f.source==='entry-registry')??findings[0];
     await call('answer_submit',{revision:authority.revision,exports:authority.exports,sourceIds:findings.map(f=>f.source)});
   },
   async investigator({call}){
     const [task]=await call('research_task') as {source:string}[];
     const source=await call('research_source',{id:task.source}) as {material:{text:string;revision:string}};
     const names=['defineSwarm','createHost','readOnly','openRecord'];
     if(source.material.text.includes('createRuntime'))names.push('createRuntime','recoverRuntime','createHarnessSession');
     const quote=source.material.text.split('\n').find(l=>l.startsWith('export {'))??'The package root exposes four functions';
     await call('research_publish',{exports:names,evidence:quote});
   },
 });
 assert.equal(e.report.outcome,'completed');verifyResearch(caseId,e);
 assert.throws(()=>verifyResearch(caseId,{...e,calls:e.calls.filter(c=>c.name!=='research_findings')}),/before reading|before Lead/);
 const forged=structuredClone(e);forged.calls.find(c=>c.name==='research_publish')!.agent='fake-investigator';
 assert.throws(()=>verifyResearch(caseId,forged),/investigator|Investigator/);
 assert.throws(()=>verifyResearch(caseId,{...e,calls:e.calls.filter(c=>c.name!=='research_catalog')}),/source catalog/);
 const changedSource=structuredClone(e);
 const material=(changedSource.calls.find(c=>c.name==='research_source')!.result as {material:{text:string}}).material;
 material.text+='\nInvented exported declaration';
 assert.throws(()=>verifyResearch(caseId,changedSource),/pinned material/);
 const wrongFinding=structuredClone(e);
 (wrongFinding.calls.find(c=>c.name==='research_publish')!.result as ExportFinding).exports=['unavailableFunction'];
 assert.throws(()=>verifyResearch(caseId,wrongFinding),/incorrect source exports/);
 const alteredDelivery=structuredClone(e);
 const delivered=alteredDelivery.calls.find(c=>c.name==='research_findings'&&(c.result as ExportFinding[]).length>0)!;
 (delivered.result as ExportFinding[])[0].evidence='Changed in transit';
 assert.throws(()=>verifyResearch(caseId,alteredDelivery),/does not match published evidence/);
 if(caseId==='R3'){
   const early=structuredClone(e);
   const third=early.calls.filter(c=>c.name==='research_spawn')[2];third.seq=0;
   assert.throws(()=>verifyResearch(caseId,early),/before Lead|before conflicting/);
 }
});

test('only a bound investigator can receive an assignment, and rejection leaves the source available', async () => {
  const failures: unknown[] = [];
  let initial = true;
  const e = await runLiveFixture(researchTrial('R1'), {
    async lead({ input, call }) {
      if (!initial) {
        const [finding] = await call('research_findings') as ExportFinding[];
        await call('answer_submit', { revision: finding.revision, exports: finding.exports, sourceIds: [finding.source] });
        return;
      }
      initial = false;
      const { documents: [source] } = await call('research_catalog') as { documents: string[] };
      const child = await call('research_spawn') as { childId: string };
      const assign = (id: string) => call('research_assign', { child: id, source });
      try {
        await assert.rejects(assign(child.childId), { code: 'DENIED' });
        await call('research_bind', child);
        for (const id of [JSON.stringify(child), input.self.id, '00000000-0000-4000-8000-000000000000']) {
          await assert.rejects(assign(id), { code: 'DENIED' });
        }
        await assign(child.childId);
        await call('research_start', child);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
    async investigator({ call }) {
      const [{ source }] = await call('research_task') as { source: string }[];
      const { material } = await call('research_source', { id: source }) as { material: { text: string } };
      await call('research_publish', { exports: ['defineSwarm', 'createHost', 'readOnly', 'openRecord'],
        evidence: material.text.split('\n').find(line => line.startsWith('export {'))! });
    },
  });
  assert.deepEqual(failures, []);
  assert.equal(e.calls.filter(c => c.name === 'research_assign' && c.code === 'DENIED').length, 4);
  verifyResearch('R1', e);
});

test('research stops an incomplete investigation when every participant is idle', async () => {
  const e = await runLiveFixture(researchTrial('R2'), {
    async lead({ call }) {
      const child = await call('research_spawn') as { childId: string };
      await call('research_bind', child);
      await call('research_start', child);
    },
    async investigator({ call }) {
      await call('research_task');
    },
  });
  assert.equal(e.report.outcome, 'failed');
  assert.equal(e.report.resources, 'released');
  assert.ok(e.facts.some(f => f.kind === 'run.quiescent'));
  assert.equal(e.calls.filter(c => c.name === 'answer_submit').length, 0);
});
