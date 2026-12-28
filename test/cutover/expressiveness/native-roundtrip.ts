// Explicit deployment preflight. Native clients call only a local scripted Responses endpoint.
// Run after building and provisioning the image. Set ANYSWARM_NATIVE_CODEX for P4.
// This file never calls an external model. Private diagnostics stay under ignored experiments/.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { campaign, type Case } from '../../../benchmarks/expressiveness/campaign.js';
import { provision, preparePair, type WorkspaceConfig } from '../../../benchmarks/expressiveness/provision.js';
import { advertisedTools, trialRoute, type RequestReceipt } from '../../../benchmarks/expressiveness/route.js';
import { runTrial } from '../../../benchmarks/expressiveness/driver.js';
import { describeTrial } from '../../../benchmarks/expressiveness/sample.js';
import { restrictTcp } from '../../../benchmarks/expressiveness/network.js';
import { verifyTransport } from '../../../benchmarks/expressiveness/checks/transport.js';
import { audit } from '../../../benchmarks/expressiveness/checks/audit.js';
import { verifyExchange } from '../../../benchmarks/expressiveness/checks/board.js';
import { exchangeTrial } from '../../../examples/swarm-program/expressiveness/live/board.js';

const model = process.env.ANYSWARM_PROBE_MODEL ?? 'native-test';
type ObjectValue = Record<string, unknown>;
const object = (x: unknown): ObjectValue => x && typeof x === 'object' && !Array.isArray(x) ? x as ObjectValue : {};
function tools(value: unknown): ObjectValue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(x => { const t = object(x); return [t, ...tools(t.tools)]; });
}
function shellCall(roster: ObjectValue[], command: string) {
  const tool = roster.find(t => typeof t.name === 'string' && ['exec_command','shell_command','bash','shell'].includes(t.name));
  assert.ok(tool, 'Writable native shell missing from declared tools');
  const parameters = object(tool.parameters ?? tool.inputSchema);
  const properties = object(parameters.properties);
  const key = 'cmd' in properties ? 'cmd' : 'command' in properties ? 'command' : 'script' in properties ? 'script' : 'command';
  return { name: String(tool.name), args: { [key]: command,
    ...(Array.isArray(parameters.required) && parameters.required.includes('description') ? { description: 'Local file roundtrip preflight' } : {}) } };
}
function send(res: ServerResponse, index: number, choice: { name: string; args: ObjectValue } | string, nested: boolean, acp: boolean) {
  const final = typeof choice === 'string';
  const item = final
    ? { type:'message',id:'msg-'+index,role:'assistant',status:'completed',content:[{type:'output_text',text:choice,annotations:[]}] }
    : nested ? { type:'custom_tool_call',id:'ctc-'+index,call_id:'call-'+index,namespace:'functions',
        name:'exec',input:'text(await tools.'+choice.name+'('+JSON.stringify(choice.args)+'));',status:'completed' }
    : { type:'function_call',id:'fc-'+index,call_id:'call-'+index,name:choice.name,arguments:JSON.stringify(choice.args),status:'completed' };
  // ACP progress is visible to an interactive user but must not prefix the
  // final application value. Exercise the real client, including a shell call.
  const progress = acp && !final ? {type:'message',id:'progress-'+index,role:'assistant',status:'completed',
    content:[{type:'output_text',text:'Checking the worktree.\n',annotations:[]}]} : undefined;
  const outputIndex=progress ? 1 : 0;
  const response = {id:'resp-'+index,object:'response',created_at:1,model,status:'completed',output:progress ? [progress,item] : [item],
    usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
  const initial = {...item,status:'in_progress',...(final ? {content:[]} : nested ? {input:''} : {arguments:''})};
  for (const e of [{type:'response.created',response:{...response,status:'in_progress',output:[]}},
    ...(progress ? [
      {type:'response.output_item.added',output_index:0,item:{...progress,status:'in_progress',content:[]}},
      {type:'response.output_text.delta',item_id:progress.id,output_index:0,content_index:0,delta:progress.content[0].text},
      {type:'response.output_item.done',output_index:0,item:progress},
    ] : []),
    {type:'response.output_item.added',output_index:outputIndex,item:initial},
    ...(final ? [{type:'response.output_text.delta',item_id:item.id,output_index:outputIndex,content_index:0,delta:choice}] : []),
    {type:'response.output_item.done',output_index:outputIndex,item}, {type:'response.completed',response}])
    res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n');
  res.end();
}

async function probe(id: Case, root: string, config: WorkspaceConfig) {
  const sample = campaign[id];
  const directory = join(root,id);
  await mkdir(directory,{mode:0o700});
  const deployment = await provision(sample.environment,directory,config);
  const fragments = [randomBytes(8).toString('hex'),randomBytes(8).toString('hex')];
  const stages = [0,0];
  const raw: ObjectValue[] = [];
  const barrier = Promise.withResolvers<void>();
  let arrivals = 0;
  const failures: string[] = [];
  const receipts: RequestReceipt[] = [];
  const upstream = createServer(async(req,res)=>{
    try {
      assert.equal(req.method,'POST');assert.equal(req.url,'/v1/responses');
      let body='';for await(const chunk of req)body+=chunk;
      const payload=JSON.parse(body) as ObjectValue;raw.push(payload);
      assert.ok(raw.length<=24,'Bounded loopback transport');
      assert.equal(payload.model,model);assert.equal(object(payload.reasoning).effort,'medium');
      const content=JSON.stringify(payload.input);
      const people=fragments.map((part,i)=>({i,at:content.indexOf(part)})).filter(x=>x.at>=0).sort((a,b)=>a.at-b.at);
      assert.ok(people.length,'Native request lost first private input');
      const who=people[0].i,own=fragments[who],peer=fragments[1-who],combined=own+'+'+peer;
      const digest=createHash('sha256').update(combined).digest('hex');
      const step=stages[who]++;
      const names=advertisedTools(payload);
      const nested=names.includes('functions')&&names.includes('exec');
      assert.ok(!names.some(t=>['collaboration','spawn_agent','send_message','spawn_agents_on_csv'].includes(t)),
        'Native delegation is out of scope');
      const roster=nested ? names.map(name=>({name,parameters:{properties:{cmd:{}}}})) : tools(payload.tools);
      const custom=(op:string,args:ObjectValue)=>{
        if(sample.backend==='freehand') return shellCall(roster,
          "/opt/freehand/bin/freehand mcp call anyswarm board_"+op+" '"+JSON.stringify(args)+"'");
        const tool=roster.find(t=>typeof t.name==='string'&&t.name.endsWith('board_'+op));
        assert.ok(tool,'Custom board tool absent');return {name:String(tool.name),args};
      };
      let choice:{name:string;args:ObjectValue}|string;
      if(step===0)choice=custom('write',{text:own});
      else if(step===1){if(++arrivals===2)barrier.resolve();await barrier.promise;choice=custom('read',{});}
      else if(step===2)choice=custom('write',{text:combined});
      else if(step===3)choice=shellCall(roster,"printf '%s' '"+combined+"' > result.txt");
      else if(step===4)choice='READY';
      else if(step===5)choice=shellCall(roster,"set -eu; value=$(cat result.txt); test \"$value\" = '"+combined+"'; printf '%s' \"$value\" | sha256sum | cut -d' ' -f1 | tr -d '\\n' > receipt.txt; cat receipt.txt");
      else if(step===6)choice=digest;
      else throw Error('Unexpected extra native request');
      send(res,raw.length,choice,nested,sample.backend==='freehand'||sample.backend==='dsh');
    }catch(error){failures.push(error instanceof Error?error.message:'Local fixture failure');barrier.resolve();if(!res.headersSent)res.writeHead(400).end();else res.destroy();}
  });
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  let route:Awaited<ReturnType<typeof trialRoute>>|undefined;
  try {
    route=await trialRoute({listen:deployment.listen,upstream:'http://127.0.0.1:'+(upstream.address() as AddressInfo).port+'/v1/responses',
      headers:{},model,effort:'medium',observe:r=>receipts.push(r)});
    const port=Number(new URL(route.baseUrl).port);
    const environment=deployment.connect(port);
    const run=await runTrial(exchangeTrial('pair',fragments),{
      environment,route,backend:sample.backend,model,effort:'medium',durationMs:60000,
      command:restrictTcp(deployment.command,[port]),binary:deployment.binary,
      async prepare(seat){const head=await preparePair(environment,seat.lease,seat.signal,sample.environment==='worktree');
        assert.match(head,/^[0-9a-f]{40}$/);if(deployment.proof.initialHead)assert.equal(head,deployment.proof.initialHead);},
    });
    await writeFile(join(directory,'run.json'),JSON.stringify(run,null,2));
    await writeFile(join(directory,'receipts.json'),JSON.stringify(receipts,null,2));
    await writeFile(join(directory,'requests.json'),JSON.stringify(raw,null,2));
    assert.deepEqual(failures,[]);
    assert.deepEqual(stages,[7,7]);
    const secondRequests=raw.filter(r=>JSON.stringify(r.input).includes('Second turn. Verify your prior work and return the digest.'));
    assert.equal(secondRequests.length,4);
    assert.ok(secondRequests.every(r=>JSON.stringify(r.input).includes('READY')),'Resumed requests lost the prior answer');
    const evidence=audit(run,receipts);verifyExchange('pair',evidence);
    verifyTransport({plan:{...describeTrial(id),durationMs:run.durationMs},provider:'loopback',run,
      workspace:deployment.proof,requests:receipts,pairHeads:[],checkpoints:[]},evidence);
    assert.equal(run.files.length,4);assert.equal(receipts.length,14);
    const commandEvents=run.events.filter(e=>e.type==='event'&&e.name==='native.effect');
    assert.ok(commandEvents.length>=4,'Missing real file command evidence');
    return {case:id,kind:'local-loopback',backend:sample.backend,environment:sample.environment,
      nativeThreads:new Set(run.events.filter(e=>e.type==='session').map(e=>e.type==='session'&&e.sessionId)).size,
      activations:4,requests:receipts.length,toolCalls:evidence.calls.length,files:run.files.length,verified:true};
  }finally{
    await route?.close();upstream.closeAllConnections();upstream.close();
    await deployment.close();
    await writeFile(join(directory,'workspace.json'),JSON.stringify(deployment.proof,null,2));
    if(sample.environment==='worktree')assert.equal(deployment.proof.sourcePreserved,true,'Original dirty repository changed');
    else{
      const allocated=deployment.proof.remote.filter(e=>e.kind==='allocated');
      const released=deployment.proof.remote.filter(e=>e.kind==='released');
      assert.equal(allocated.length,2);assert.equal(released.length,2);
      assert.equal(new Set(allocated.map(e=>e.resourceId)).size,2);
      for(const original of allocated){
        assert.ok(released.some(e=>e.resourceId===original.resourceId&&e.identity===original.identity));
        assert.ok(deployment.proof.absent.includes(original.resourceId),'Remote resource still exists');
      }
      if(sample.environment==='docker')assert.equal(deployment.proof.networkRemoved,true,'Trial network was not removed');
    }
  }
}

const selected=process.argv.slice(2);const ids=(selected.length?selected:['P0','P1','P2','P3','P4','P5']) as Case[];
assert.ok(ids.every(id=>/^P[0-5]$/.test(id)),'Select P0 through P5 only');
const out=join(process.cwd(),'experiments');await mkdir(out,{recursive:true,mode:0o700});
const root=await mkdtemp(join(out,'native-roundtrip-'));
const sandboxPath=process.env.ANYSWARM_SANDBOX_CONFIG??join(process.env.HOME??'','.config/anyswarm/opensandbox.json');
let sandbox:WorkspaceConfig['sandbox'];
if(ids.includes('P5')){
  const privateConfig=JSON.parse(await readFile(sandboxPath,'utf8')) as {endpoint:string;apiKey?:string};
  sandbox={endpoint:privateConfig.endpoint,apiKey:privateConfig.apiKey,gateway:'172.17.0.1'};
}
const config:WorkspaceConfig={image:process.env.ANYSWARM_TEST_IMAGE,sandbox,
 codex:process.env.ANYSWARM_NATIVE_CODEX};
for(const id of ids){
  try{console.log(JSON.stringify(await probe(id,root,config)));}
  catch(error){console.error(JSON.stringify({case:id,kind:'local-loopback',error:error instanceof Error?error.message:'Failed'}));process.exitCode=1;}
}
