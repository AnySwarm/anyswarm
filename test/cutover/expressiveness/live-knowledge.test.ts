import assert from 'node:assert/strict';
import { test } from 'node:test';
import { knowledgeTrial } from '../../../examples/swarm-program/expressiveness/live/knowledge.js';
import { verifyKnowledge, verifyRecoveryPlans, knowledgeAssessment } from '../../../benchmarks/expressiveness/checks/knowledge.js';
import { runLiveFixture } from './live-fixture.js';

export const assessment = { fixedTopologyResumes: true, controllerResumes: false, codexTurnReplays: false,
  sourceLocations: ['src/run/index.ts','src/core/recovery/journal.ts','src/codex/index.ts'],
  checks: [{durable:true,controller:false,planOk:true},{durable:true,controller:true,planOk:false}] };

test('expressiveness knowledge native protocol fixture validates chain, ranking, fresh sessions and safe SDK probes',async()=>{
 const trial=knowledgeTrial();
 const e=await runLiveFixture(trial,{async researcher({input,call}){
   const prompt=input.prompt;
   await call('knowledge_search',{query:'durable recovery source',limit:8});
   if(prompt.includes('finding-1')){
     await call('sources_inspect',{id:'host-plan'});
     await call('knowledge_publish',{id:'finding-1',text:'Fixed topology recovery source src/run/index.ts',refs:[]});
   }else if(prompt.includes('finding-2')){
     await call('sources_inspect',{id:'recovery-eligibility'});
     await call('knowledge_visit',{id:'finding-1',direction:'self',limit:8});
     await call('knowledge_publish',{id:'finding-2',text:'Controller recovery restriction source src/core/recovery/journal.ts',refs:[{id:'finding-1',reason:'Build on fixed topology condition'}]});
   }else if(prompt.includes('finding-3')){
     await call('sources_inspect',{id:'codex-replay'});
     await call('knowledge_visit',{id:'finding-2',direction:'self',limit:8});
     await call('knowledge_publish',{id:'finding-3',text:'Codex recovery is unsupported source src/codex/index.ts',refs:[{id:'finding-2',reason:'Combine controller restrictions with executor replay guard'}]});
   }else{
     await call('knowledge_visit',{id:'finding-2',direction:'self',limit:8});
     await call('knowledge_visit',{id:'finding-3',direction:'self',limit:8});
     await call('knowledge_publish',{id:'summary',text:JSON.stringify(assessment),refs:[{id:'finding-2',reason:'Use controller restriction'},{id:'finding-3',reason:'Use Codex replay restriction'}]});
   }
 }});
 assert.equal(e.report.outcome,'completed');
 verifyKnowledge(e);await verifyRecoveryPlans(knowledgeAssessment(e));
 assert.throws(()=>verifyKnowledge({...e,calls:e.calls.filter(c=>c.name!=='knowledge_visit')}),/not read|reuse chain/);
 const wrong=structuredClone(e);const query=wrong.calls.find(c=>c.name==='knowledge_search')!;
 (query.result as {score:number}[])[0].score+=1;
 assert.throws(()=>verifyKnowledge(wrong),/score/);
 const sourceMissing={...e,calls:e.calls.filter(c=>c.name!=='sources_inspect')};
 assert.throws(()=>verifyKnowledge(sourceMissing),/source inspection/);
 const changedVisit=structuredClone(e);
 (changedVisit.calls.find(c=>c.name==='knowledge_visit')!.result as {text:string}[])[0].text='A fabricated predecessor with the same ID';
 assert.throws(()=>verifyKnowledge(changedVisit),/changed stored content/);
 const changedSource=structuredClone(e);
 (changedSource.calls.find(c=>c.name==='sources_inspect')!.result as {text:string}).text+='\nAdditional invented claim';
 assert.throws(()=>verifyKnowledge(changedSource),/pinned material/);
 const reusedSession=structuredClone(e);const resumed=reusedSession.events.find(c=>c.type==='session');
 if(resumed?.type==='session')resumed.resumed=true;
 assert.throws(()=>verifyKnowledge(reusedSession),/reused private context/);
 await assert.rejects(verifyRecoveryPlans({...assessment,checks:[{durable:true,controller:true,planOk:true},{durable:true,controller:false,planOk:true}]}),/disagrees/);
});
