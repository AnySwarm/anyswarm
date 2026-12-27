import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { teamsTrial } from '../../../examples/swarm-program/expressiveness/live/teams.js';
import { verifyTeams, teamCandidate, teamChecks, teamChecksFor } from '../../../benchmarks/expressiveness/checks/teams.js';
import type { TeamState, TeamMessage, TeamTask } from '../../../examples/swarm-program/expressiveness/teams.js';
import { runLiveFixture } from './live-fixture.js';
import type { Json } from '@anyswarm/core/build';

const executionSource="function execution(record){return ['stopped','running','unknown'].includes(record.execution)?record.execution:'unknown';}";
const resourceSource="function resources(record,codec){return record[codec.field]===codec.released?'released':record[codec.field]===codec.pending?'pending':'unknown';}";

for (const slow of [false, true]) test('Team verifies task ownership and private transfer with a ' +
  (slow ? 'slow' : 'fast') + ' integrator', async () => {
 const allJoined=Promise.withResolvers<void>();let joined=0;
 const seen=new Set<string>();
 const acknowledged = Promise.withResolvers<void>();
 const e=await runLiveFixture(teamsTrial(),{
   async lead({call}){
     await call('team_join');
     for(const [id,dependencies] of [['execution',[]],['resources',[]],['summary',['execution','resources']]] as const)
       await call('team_create',{id,dependencies:[...dependencies]});
     for(let i=0;i<3;i++){
       const {childId}=await call('team_spawn') as {childId:string};
       await call('team_bind',{childId});await call('team_start',{childId});
     }
   },
   async member({input,call}){
     await call('team_join');
     if(!seen.has(input.self.id)){seen.add(input.self.id);if(++joined===3)allJoined.resolve();}
     const state=await call('team_list') as TeamState;
     if (slow && state.tasks.find(t => t.id === 'resources')?.owner === input.self.id) {
       const inbox = await call('team_inbox') as TeamMessage[];
       if (inbox.some(m => m.body === 'confirm')) acknowledged.resolve();
     }
     let chosen:TeamTask|undefined;
     for(const task of state.tasks.filter(t=>!t.owner)){
       try{chosen=await call('team_claim',{id:task.id}) as TeamTask;break;}
       catch(error){if((error as {code?:string}).code!=='CONFLICT')throw error;}
     }
     if(!chosen){await setTimeout(2);return;}
     const brief=await call('team_brief',{id:chosen.id}) as {privateCodec?:Json};
     if(chosen.id==='execution'){
       await call('team_complete',{id:chosen.id,result:{source:executionSource,notes:'Read the execution state'}});return;
     }
     if(chosen.id==='resources'){
       await allJoined.promise;
       const peers=await call('team_list') as TeamState;
       const lead=peers.tasks[0].creator;
       for(const to of peers.members.filter(id=>id!==input.self.id&&id!==lead))
         await call('team_send',{to,body:{kind:'resource-codec',codec:brief.privateCodec!}});
       await call('team_complete',{id:chosen.id,result:{source:resourceSource,notes:'Interpret resources using the supplied codec argument'}});return;
     }
     if (slow) {
       // Idle peers must not exhaust the budget. A later message must wake its recipient
       // even while this author is still running.
       await setTimeout(300);
       const to = state.tasks.find(t => t.id === 'resources')!.owner!;
       await call('team_send', { to, body: 'confirm' });
       await acknowledged.promise;
     }
     const current=await call('team_list') as TeamState;
     const messages=await call('team_inbox') as TeamMessage[];
     const message=messages.find(m=>(m.body as {kind?:string}).kind==='resource-codec');
     assert.ok(message);
     const codec=(message.body as {codec:Json}).codec;
     const parts=current.tasks.filter(t=>t.id!=='summary').map(t=>(t.result as {source:string}).source);
     const source="import {readFileSync} from 'node:fs';\n"+parts.join('\n')+'\nconst codec='+JSON.stringify(codec)+";\nconst r=JSON.parse(readFileSync(0,'utf8'));\nconst x=execution(r),y=resources(r,codec);\nconst status=x==='stopped'&&y==='released'&&r.evidence==='complete'?'complete':x==='running'||y==='pending'?'pending':'inconclusive';\nconsole.log(JSON.stringify({status,execution:x,resources:y}));\n";
     await call('team_complete',{id:chosen.id,result:{source,notes:'Integrate both peer functions with direct private codec'}});
   },
 });
 assert.equal(e.report.outcome,'completed');verifyTeams(e);
 const previous = new Map<string, number>();
 for (const fact of e.facts) {
   if (fact.kind !== 'activation.dispatched') continue;
   const last = previous.get(fact.actorId!);
   if (last !== undefined) assert.ok(e.facts.some(f =>
     f.kind === 'medium.committed' && last < f.seq && f.seq < fact.seq), 'Unchanged state triggered another turn');
   previous.set(fact.actorId!, fact.seq);
 }
 const joins = e.facts.filter(f => f.kind === 'medium.committed' && (f.data as {op:string}).op === 'join');
 assert.equal(joins.length, 4, 'Rejoining must not wake idle teammates');
 const cases=teamChecksFor(e);
 assert.equal(cases.length,3);assert.equal(teamChecks.length,3);
 const field=Object.keys(cases[0].input as object).find(k=>k.startsWith('lease_'));
 assert.ok(field&&teamCandidate(e).includes(field));
 assert.throws(()=>verifyTeams({...e,calls:e.calls.filter(c=>c.name!=='team_inbox')}),/never read/);
 const finalOwner=e.calls.find(c=>c.name==='team_claim'&&!c.code&&(c.result as TeamTask).id==='summary')!.agent;
 const withoutSources={...e,calls:e.calls.filter(c=>c.name!=='team_list'||c.agent!==finalOwner)};
 assert.throws(()=>verifyTeams(withoutSources),/read both completed predecessor sources/);
 const alteredMessage=structuredClone(e);
 for(const c of alteredMessage.calls.filter(c=>c.name==='team_inbox'&&!c.code))
   for(const message of c.result as TeamMessage[])message.body={kind:'resource-codec',codec:'unrelated data'};
 assert.throws(()=>verifyTeams(alteredMessage),/never read the direct message/);
 const alteredArtifact=structuredClone(e);
 const artifact=alteredArtifact.calls.find(c=>c.name==='team_complete'&&!c.code&&(c.result as TeamTask).id==='summary')!;
 (artifact.input as {result:{source:string}}).result.source='Different source from the returned committed artifact';
 assert.throws(()=>verifyTeams(alteredArtifact),/differs from the submitted source/);
 const wrong=structuredClone(e);wrong.calls.find(c=>c.name==='team_complete')!.agent='fake';
 assert.throws(()=>verifyTeams(wrong),/current owner/);
 const early=structuredClone(e);early.calls.find(c=>c.name==='team_claim'&&!c.code&&(c.result as TeamTask).id==='summary')!.seq=0;
 assert.throws(()=>verifyTeams(early),/before dependencies/);
});

test('repeated registration and reads cannot keep an idle report team running', async () => {
  const trial = teamsTrial();
  const e = await runLiveFixture(trial, {
    async lead({ call }) {
      await call('team_join');
      const child = await call('team_spawn') as { childId: string };
      await call('team_bind', child);
      await call('team_start', child);
    },
    async member({ call }) {
      await call('team_join');
      await call('team_list');
      await call('team_inbox');
    },
  });
  assert.equal(e.report.outcome, 'failed');
  assert.equal(e.report.resources, 'released');
  assert.equal(e.calls.filter(c => c.name === 'team_inbox').length, 2);
  assert.ok(e.facts.some(f => f.kind === 'run.quiescent'));
});
