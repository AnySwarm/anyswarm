import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@anyswarm/core/build';
import { knowledgeTrial, type FindingClaim, type FindingDocument, type ReadFinding, type SourceBasis } from '../../../examples/swarm-program/expressiveness/live/knowledge.js';
import { sourceMaterials } from '../../../examples/swarm-program/expressiveness/live/materials.js';
import { verifyKnowledge, verifyRecoveryPlans, knowledgeAssessment } from '../../../benchmarks/expressiveness/checks/knowledge.js';
import { runLiveFixture } from './live-fixture.js';

export const assessment = { fixedTopologyResumes: true, controllerResumes: false, codexTurnReplays: false,
  sourceLocations: ['docs/en/swarm-program.md','src/run/index.ts','src/core/recovery/journal.ts','src/codex/index.ts'],
  checks: [{durable:true,controller:false,planOk:true},{durable:true,controller:true,planOk:false}] };
const basis = (sourceId:string, needle:string): SourceBasis => ({sourceId,
  quote: sourceMaterials.find(s => s.id === sourceId)!.text.split('\n').find(line => line.includes(needle))!});
const origin = (field:FindingClaim['field'],value:boolean,b:SourceBasis): FindingClaim => ({field,value,basis:[b],uses:[]});
function predecessor(entry:ReadFinding,field:FindingClaim['field']): FindingClaim {
  const doc = JSON.parse(entry.text) as FindingDocument;
  const claim = doc.claims.find(c => c.field === field)!;
  assert.ok(claim && entry.receipt);
  const all = [...claim.basis,...claim.uses.flatMap(u => u.support)];
  const support = [...new Map(all.map(b => [JSON.stringify(b),b])).values()];
  return {field,value:claim.value,basis:[],uses:[{id:entry.id,receipt:entry.receipt,field,value:claim.value,support}]};
}

async function fixture(alter?: 'unrelated'|'value'|'premise-only') {
 return runLiveFixture(knowledgeTrial(),{async researcher({input,call}){
   const publish = async(id:string,claims:FindingClaim[],final=false) => {
     const refs = [...new Set(claims.flatMap(c => c.uses.map(u => u.id)))].map(id => ({id,reason:'Use the cited structured recovery claim and its pinned source support'}));
     await call('knowledge_publish',{id,text:JSON.stringify({claims,...(final?{assessment}:{})}),refs} as unknown as Json);
   };
   await call('knowledge_search',{query:'durable recovery source',limit:8});
   if(input.prompt.includes('finding-1') && !input.prompt.includes('finding-2')){
     await call('sources_inspect',{id:'guide-recovery'});
     const b = basis('guide-recovery','only for a fixed topology');
     if(alter === 'unrelated') b.quote = '### Resume a versioned autonomous Run on one machine';
     await publish('finding-1',[origin('fixedTopologyResumes',alter === 'value'?false:true,b)]);
   }else if(input.prompt.includes('publish finding-2')){
     await call('sources_inspect',{id:'host-plan'});
     await call('sources_inspect',{id:'recovery-eligibility'});
     const [prior] = await call('knowledge_visit',{id:'finding-1',direction:'self',limit:8}) as unknown as ReadFinding[];
     await publish('finding-2',[predecessor(prior,'fixedTopologyResumes'),
       origin('controllerResumes',false,basis('host-plan','const blocked =')),
       origin('nonRecoverableExecutorResumes',false,basis('recovery-eligibility','!profile.executor.nonRecoverable'))]);
   }else if(input.prompt.includes('Publish finding-3')){
     await call('sources_inspect',{id:'codex-replay'});
     const [prior] = await call('knowledge_visit',{id:'finding-2',direction:'self',limit:8}) as unknown as ReadFinding[];
     const inherited = predecessor(prior,'nonRecoverableExecutorResumes');
     const claim = {...origin('codexTurnReplays',false,basis('codex-replay','nonRecoverable: true')),uses:inherited.uses};
     if(alter === 'premise-only') claim.basis=[];
     await publish('finding-3',[claim]);
   }else{
     const [second] = await call('knowledge_visit',{id:'finding-2',direction:'self',limit:8}) as unknown as ReadFinding[];
     const [third] = await call('knowledge_visit',{id:'finding-3',direction:'self',limit:8}) as unknown as ReadFinding[];
     await publish('summary',[predecessor(second,'fixedTopologyResumes'),predecessor(second,'controllerResumes'),predecessor(third,'codexTurnReplays')],true);
   }
 }});
}

test('knowledge binds source-supported claims to anonymous read receipts and exact inherited support',async()=>{
 const e=await fixture();assert.equal(e.report.outcome,'completed');
 verifyKnowledge(e);await verifyRecoveryPlans(knowledgeAssessment(e));
 assert.throws(()=>verifyKnowledge({...e,calls:e.calls.filter(c=>c.name!=='knowledge_visit')}),/not read/);
 const wrong=structuredClone(e);(wrong.calls.find(c=>c.name==='knowledge_search')!.result as {score:number}[])[0].score+=1;
 assert.throws(()=>verifyKnowledge(wrong),/score/);
 assert.throws(()=>verifyKnowledge({...e,calls:e.calls.filter(c=>c.name!=='sources_inspect')}),/source inspection/);
 const changedVisit=structuredClone(e);
 (changedVisit.calls.find(c=>c.name==='knowledge_visit')!.result as {text:string}[])[0].text='A fabricated predecessor with the same ID';
 assert.throws(()=>verifyKnowledge(changedVisit),/changed stored content/);
 const changedSource=structuredClone(e);
 (changedSource.calls.find(c=>c.name==='sources_inspect')!.result as {text:string}).text+='\nInvented source';
 assert.throws(()=>verifyKnowledge(changedSource),/source inspection|pinned material/);
 const forged=structuredClone(e);const publication=forged.calls.find(c=>c.name==='knowledge_publish' && (c.result as {id:string}).id==='finding-2')!;
 const doc=JSON.parse((publication.result as {text:string}).text) as FindingDocument;
 doc.claims[0].uses[0].receipt='00000000-0000-4000-8000-000000000000';
 (publication.result as {text:string}).text=(publication.input as {text:string}).text=JSON.stringify(doc);
 assert.throws(()=>verifyKnowledge(forged),/receipt was not read/);
 const substituted=structuredClone(e);const pub=substituted.calls.find(c=>c.name==='knowledge_publish' && (c.result as {id:string}).id==='finding-3')!;
 const unrelated=JSON.parse((pub.result as {text:string}).text) as FindingDocument;
 unrelated.claims[0].uses[0].field='controllerResumes';
 (pub.result as {text:string}).text=(pub.input as {text:string}).text=JSON.stringify(unrelated);
 assert.throws(()=>verifyKnowledge(substituted),/claim\/value\/support|unrelated/);
 const late=structuredClone(e);const visit=late.calls.find(c=>c.name==='knowledge_visit')!;visit.replySeq=publication.seq+10000;
 assert.throws(()=>verifyKnowledge(late),/not read/);
 const early=structuredClone(e);const stop=early.facts.find(f=>f.kind==='resource.released')!;
 const readyIndex=early.facts.findIndex(f=>f.kind==='agent.ready' && f.subject?.id!==stop.subject?.id);
 const facts=[...early.facts];facts.splice(facts.indexOf(stop),1);facts.splice(readyIndex+1,0,stop);
 assert.throws(()=>verifyKnowledge({...early,facts}),/Successor preceded/);
 const reused=structuredClone(e);const session=reused.events.find(c=>c.type==='session');if(session?.type==='session')session.resumed=true;
 assert.throws(()=>verifyKnowledge(reused),/reused private context/);
 await assert.rejects(verifyRecoveryPlans({...assessment,checks:[{durable:true,controller:true,planOk:true},{durable:true,controller:false,planOk:true}]}),/disagrees/);
});

test('knowledge rejects unrelated predecessor evidence and changed claim values in fully consistent real Host records',async()=>{
 // These faulty contributions really commit, are read with real receipts, and are
 // faithfully carried into later publications. No digest/content mismatch is involved.
 for(const alter of ['unrelated','value','premise-only'] as const){
   const e=await fixture(alter);assert.equal(e.report.outcome,'completed');
   assert.throws(()=>verifyKnowledge(e),/unrelated to decisive pinned source|unrelated to citing conclusion/);
 }
});
