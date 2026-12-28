import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineSwarm, type AgentPort } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { createKnowledgeMedium, type KnowledgeHit } from '../../../examples/swarm-program/expressiveness/scalemas.js';
import { teamMedium } from '../../../examples/swarm-program/expressiveness/teams.js';
import { agenshContext } from '../../../examples/swarm-program/expressiveness/agensh.js';
import { bound, initial, limits, request } from '../../../examples/swarm-program/expressiveness/common.js';

async function exercise(definition:ManagedDefinition, run:(port:AgentPort)=>Promise<void>){
 const host=createHost({managed:{fixture:definition},profiles:{test:{provider:localProvider(),executor:scriptExecutor(run)}}});
 const program=defineSwarm<null>({name:'medium-contract',async setup(s){
   const medium=await s.mount('fixture',{ownership:'owned',adapter:'fixture',config:{}},request('mount'));
   const a=await s.spawn({name:'caller',profile:'test'},request('caller'));
   await s.bind(a,medium,[{topic:'state',ops:Object.keys(definition.manifest)}],initial('grant'));
   await s.activate(a,null,request('start'));
 },async controller(c){
   const {cursor}=await c.snapshot();
   for await(const f of c.watch(c.run,{after:cursor,signal:c.signal})){
     if(f.kind==='activation.failed')throw Error('Medium contract assertion failed');
     if(f.kind==='activation.settled')return c.finish(null,request('done'));
   }
 }});
 const handle=await host.start(program,null,limits(1),request('run'));
 const report=await handle.result();
 assert.equal(report.outcome,'completed');assert.equal(report.resources,'released');
 assert.equal(openRecord(await handle.exportRecord()).verify().verdict,'consistent');
}

test('expressiveness knowledge read caps, reference integrity, exact half-life and tie changes use actual transactions',async()=>{
 let now=0;
 await exercise(createKnowledgeMedium({now:()=>now,halfLifeMs:1000}),async p=>{
   const m=await bound(p,'fixture');
   for(let i=0;i<10;i++)await p.invoke(m,'publish',{id:'item'+i,text:'retrieval term',refs:[]},request('publish'+i));
   await assert.rejects(p.invoke(m,'publish',{id:'bad',text:'x',refs:[{id:'absent',reason:'not real'}]},request('dangling')),{code:'CONFLICT'});
   await assert.rejects(p.invoke(m,'publish',{id:'bad',text:'x',refs:[{id:'item0',reason:''}]},request('reason')),{code:'INVALID'});
   await assert.rejects(p.invoke(m,'search',{query:'retrieval',limit:9},request('too-many')),{code:'INVALID'});
   await assert.rejects(p.invoke(m,'visit',{id:'item0',direction:'outgoing',limit:9},request('too-many-refs')),{code:'INVALID'});
   const search=async(key:string)=>(await p.invoke(m,'search',{query:'retrieval',limit:8},request(key))).value as KnowledgeHit[];
   const before=await search('before'); assert.equal(before.length,8);
   await p.invoke(m,'publish',{id:'citer',text:'supporting note',refs:[{id:'item0',reason:'uses first result'}]},request('citation'));
   const fresh=await search('fresh');assert.equal(fresh[0].id,'item0');assert.equal(fresh[0].citations,1);
   now=1000;const half=await search('half');assert.equal(half[0].citations,0.5);
   assert.ok(Math.abs(half[0].score/fresh[0].score-0.75)<1e-12);
   const incoming=(await p.invoke(m,'visit',{id:'item0',direction:'incoming',limit:1},request('incoming'))).value as {id:string}[];
   assert.deepEqual(incoming.map(x=>x.id),['citer']);
   assert.doesNotMatch(JSON.stringify(half),/"author"|"subject"/);
 });
 const order:string[][]=[];
 now=0;
 await exercise(createKnowledgeMedium({now:()=>now,halfLifeMs:1000,citationWeight:0}),async p=>{
   const m=await bound(p,'fixture');
   for(let i=0;i<10;i++)await p.invoke(m,'publish',{id:'equal'+i,text:'term',refs:[]},request('publish'+i));
   for(const tick of [0,1000]){now=tick;const page=await p.invoke(m,'search',{query:'term',limit:8},request('at'+tick));order.push((page.value as {id:string}[]).map(x=>x.id));}
 });
 assert.notDeepEqual(order[0],order[1]);
});

test('expressiveness Teams rejects cycles, wrong owners and repeated completion without mutating tasks',async()=>{
 await exercise(teamMedium,async p=>{
   const m=await bound(p,'fixture');
   await p.invoke(m,'join',{},request('join'));
   await assert.rejects(p.invoke(m,'create',{id:'cycle',dependencies:['cycle']},request('cycle')),{code:'INVALID'});
   await p.invoke(m,'create',{id:'first',dependencies:[]},request('first'));
   await p.invoke(m,'create',{id:'next',dependencies:['first']},request('next'));
   await assert.rejects(p.invoke(m,'claim',{id:'next'},request('blocked')),{code:'CONFLICT'});
   await assert.rejects(p.invoke(m,'complete',{id:'first',result:1},request('unowned')),{code:'CONFLICT'});
   await p.invoke(m,'claim',{id:'first'},request('claim'));
   await p.invoke(m,'complete',{id:'first',result:1},request('complete'));
   await assert.rejects(p.invoke(m,'complete',{id:'first',result:2},request('rewrite')),{code:'CONFLICT'});
   await p.invoke(m,'claim',{id:'next'},request('unblocked'));
   const list=(await p.invoke(m,'list',{},request('list'))).value as {tasks:{id:string,result?:number}[]};
   assert.equal(list.tasks.find(t=>t.id==='first')!.result,1);
 });
});

test('expressiveness Agensh retirement rejects a late declaration and preserves its public checkpoint',async()=>{
 await exercise(agenshContext,async p=>{
   const m=await bound(p,'fixture');
   await p.invoke(m,'claim',{task:'normalize'},request('claim'));
   await assert.rejects(p.invoke(m,'retire',{checkpoint:'absent',reason:'done'},request('early')),{code:'CONFLICT'});
   await p.invoke(m,'publish',{commit:'abc',summary:'public checkpoint'},request('publish'));
   await p.invoke(m,'retire',{checkpoint:'abc',reason:'ready to hand over'},request('retire'));
   await assert.rejects(p.invoke(m,'claim',{task:'late'},request('late')),{code:'DENIED'});
   const state=(await p.invoke(m,'inspect',{},request('state'))).value as {claims:unknown[],retirements:unknown[]};
   assert.equal(state.claims.length,1);assert.equal(state.retirements.length,1);
 });
});

test('Agensh keeps older public checkpoints and enforces retirement after more than one value of history', async () => {
  await exercise(agenshContext, async port => {
    const medium = await bound(port, 'fixture');
    const publish = (n: number) => port.invoke(medium, 'publish', {
      commit: 'commit-' + n, summary: 'handoff ' + '📝'.repeat(800),
    }, request('publish-' + n));
    for (let n = 0; n < 48; n++) await publish(n);
    // A replay must not add a new row. A new write must not shift a saved page boundary.
    await publish(47);
    const commits: string[] = [];
    let before: string | undefined;
    let pages = 0;
    do {
      const { value } = await port.invoke(medium, 'inspect', before ? { before } : {}, request('page-' + pages));
      const page = value as { publications: { commit: string }[]; older?: string };
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 65536);
      commits.unshift(...page.publications.map(p => p.commit));
      before = page.older;
      if (pages++ === 0) await publish(48);
      assert.ok(pages <= 48);
    } while (before);
    assert.ok(pages > 1);
    assert.deepEqual(commits, Array.from({ length: 48 }, (_, n) => 'commit-' + n));
    await assert.rejects(port.invoke(medium, 'inspect', { before: 'unknown' }, request('invalid-page')));
    await port.invoke(medium, 'retire', { checkpoint: 'commit-0', reason: 'done' }, request('retire'));
    await assert.rejects(publish(49), { code: 'DENIED' });
    const state = (await port.invoke(medium, 'inspect', {}, request('latest'))).value as { retirements: { checkpoint: string }[] };
    assert.equal(state.retirements[0]?.checkpoint, 'commit-0');
  });
});
