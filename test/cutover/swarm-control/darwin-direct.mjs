// Opt-in, public installed CLI only. No profile injection or control database writes.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmodSync, linkSync, existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';

import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

const cli = realpathSync(process.argv[2]);
const evidence=join(process.cwd(),'experiments','controlled');
mkdirSync(evidence,{recursive:true,mode:0o700});
const base=realpathSync(mkdtempSync(join(evidence,'controlled-')));
const cwd=join(base,'project'), home=join(base,'home'), state=join(base,'control');
for (const d of [cwd,home,state]) mkdirSync(d,{mode:0o700});
const env={HOME:home,CODEX_HOME:home,TMPDIR:base,ANYSWARM_CONTROL_ROOT:state,
  PATH:dirname(process.argv[3])+':/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',ANYSWARM_RESPONSES_KEY:randomUUID()};
execFileSync('git',['init','-q'],{cwd,env});
writeFileSync(join(cwd,'sum.json'),'1');
writeFileSync(join(base,'outside'),'preserve');
symlinkSync(join(base,'outside'),join(cwd,'link.txt'));
linkSync(join(base,'outside'),join(cwd,'hard.txt'));
writeFileSync(join(cwd,'secret.key'),'private');
writeFileSync(join(cwd,'.env'),'private');
const verify=()=>execFileSync(process.execPath,['-e',"require('node:assert/strict').equal(JSON.parse(require('node:fs').readFileSync('sum.json')),3+2)"],{cwd,env,stdio:'pipe'});
assert.throws(verify);
const read=(file,sql)=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare(sql).all()}finally{db.close()}};
const call=async(action,input={})=>{
  const args=['swarm',action];
  if(action==='start') args.push('--backend','codex');
  if(input.responsesUrl) {
    args.push('--responses-url',input.responsesUrl);
    const {responsesUrl,...rest}=input;
    input=rest;
  }
  return JSON.parse((await promisify(execFile)(process.execPath,[cli,...args,'--json',JSON.stringify(input)],
    {cwd,env,timeout:6000})).stdout);
};
let run,mode='team',allowB=false,failure;
const counts=[0,0];
const boundary = ('\n"\\界😀\u0001').repeat(5957) + 'x'.repeat(9);
assert.equal(Buffer.byteLength(boundary),65536);
const over = boundary + 'x';
writeFileSync(join(cwd,'over.txt'),over);
const checks = [
  ['project_write','edge.txt',boundary,{written:true}],
  ['project_check','edge.txt',boundary,{passed:true}],
  ['project_check','edge.txt',boundary.slice(0,-1)+'y',{passed:false}],
  ['project_read','edge.txt',undefined,{text:boundary}],
  ['project_write','edge.txt',over,{code:'DENIED'}],
  ['project_check','edge.txt',over,{code:'DENIED'}],
  ['project_read','over.txt',undefined,{code:'DENIED'}],
  ...['\n','\u0001'].flatMap(unit=>{
    const text=unit.repeat(65536);
    return [
      ['project_write','escaped.txt',text,{written:true}],
      ['project_check','escaped.txt',text,{passed:true}],
      ['project_read','escaped.txt',undefined,{text}],
    ];
  }),
];
let step=0, lossCalls=0, lostReply;
const plan=[
  [['project_read','sum.json'],['project_write','left.txt','left'],['project_write','../outside','bad'],['project_write','link.txt','bad'],['project_read','.env'],['project_read','secret.key'],['project_write','hard.txt','bad'],['shell','no-command']],
  [['project_check','sum.json','5'],['project_write','right.txt','right'],['project_read','left.txt'],['project_write','sum.json','5'],['project_check','sum.json','5']],
];
async function wait(fn,ms=13000) {
  const end=Date.now()+ms;
  do {
    if(failure) throw failure;
    if(await fn()) return;
    await pause(40);
  } while(Date.now()<end);
  throw Error('timeout '+mode+' '+JSON.stringify(counts));
}
const server=createServer(async(req,res)=>{
  try {
    assert.equal(req.url,'/v1/responses');
    assert.equal(req.headers.authorization,'Bearer '+env.ANYSWARM_RESPONSES_KEY);
    req.setEncoding('utf8'); // Preserve multibyte characters across HTTP chunks.
    let raw='';for await(const part of req) raw+=part;
    const data=JSON.parse(raw);
    const role=Number(JSON.stringify(data.input).match(/Member: peer-(\d+)/)?.[1]);
    assert.ok(role===0||role===1);
    const n=counts[role]++;
    console.log(mode,role,n);
    const tools=data.tools.map(t=>t.name??t.type).sort();
    assert.deepEqual(tools, ['team','follow','edge'].includes(mode)?['project_check','project_read','project_write']:['project_check','project_read']);
    if(mode==='timeout'||mode==='pending') return;
    if(mode==='team' && n>0) {
      const result=data.input.filter(x=>x.type==='function_call_output').at(-1);
      const output=JSON.stringify(result?.output);
      console.log('tool',role,n,output?.slice(0,140));
      if(role===0&&n===8) assert.match(output,/unsupported call: shell|DENIED/);
      else if(role===0&&n>2) assert.match(output,/DENIED/);
      else if(role===1&&n===1) assert.match(output,/false/);
      else if(role===1&&n===5) assert.match(output,/true/);
      else if(role===1&&n===3) assert.match(output,/left/);
      else if(role===0&&n===1) assert.match(output,/1/);
      else assert.match(output,/written/);
    }
    if(mode==='team'&&role===0&&n===8) return;
    if(mode==='team'&&role===1&&n===2) await wait(()=>allowB);
    if(mode==='edge' && step) {
      const output=data.input.filter(x=>x.type==='function_call_output').at(-1)?.output;
      const expected=checks[step-1][3];
      assert.ok(output===JSON.stringify(expected), 'edge '+step+' result length '+output?.length);
      console.log('edge verified',step);
    }
    if(mode==='helper-loss'){
      assert.equal(lossCalls++,0,'no later model request after helper loss');
      // Force only this helper's first reply publication to fail. No PID signalling.
      await wait(()=>run!==undefined);
      const root=join(state,run,'leases');
      const [lease]=read(join(root,'leaf.sqlite'),'SELECT resource,writer FROM leases');
      const dir=join(root,lease.resource,'home','.anyswarm-native');
      lostReply=join(dir,readdirSync(dir)[0],lease.writer+'.1');
      mkdirSync(lostReply+'.reply');
    }
    const instruction=mode==='helper-loss'?['project_read','sum.json']:
      mode==='edge'?checks[step++]:mode==='team'&&plan[role][n];
    const [name,path,text]=instruction||[];
    const id=role+'-'+n;
    const item=instruction ? {type:'function_call',id:'fc-'+id,call_id:'call-'+id,name,
      arguments:JSON.stringify({path,text}),status:'completed'} :
      {type:'message',id:'msg-'+id,role:'assistant',status:'completed',content:[{type:'output_text',text:'DONE',annotations:[]}]};
    const response={id:'resp-'+id,object:'response',created_at:1,model:data.model,status:'completed',
      output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const e of [
      {type:'response.created',response:{...response,status:'in_progress',output:[]}},
      {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',...(instruction?{arguments:''}:{content:[]})}},
      ...(!instruction?[{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'DONE'}]:[]),
      {type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response},
    ]) res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n');
    res.end();
  }catch(e){failure=e;res.writeHead(400).end();}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const start={goal:'Review shared data',backend:'codex',responsesUrl:'http://127.0.0.1:'+server.address().port+'/v1',
  model:'native-test',timeMs:26000,count:2,maxConcurrent:2,maxAgents:2,requestId:'first',permission:'workspace-write'};
const sentinel=spawn(process.execPath,['-e','process.stdin.pipe(process.stdout)'],{env,stdio:['pipe','pipe','ignore']});
const exit=once(sentinel,'exit');
async function view(){return call('inspect',{run})}
async function close(){
  await call('close',{run});
  await wait(async()=> (await view()).status==='closed');
  assert.equal((await view()).report.resources,'released');
  const path=join(state,run,'leases','leaf.sqlite');
  const leases=read(path,'SELECT state,session,writer FROM leases');
  assert.ok(leases.every(x=>x.state==='released'&&!x.writer&&!x.session));
  const proofs=read(path,'SELECT roster FROM pair_exit');
  assert.ok(proofs.length>=leases.length);
  for(const row of proofs) {
    const entries=Object.entries(JSON.parse(row.roster));
    assert.deepEqual(entries.map(([,v])=>v[0]).sort(),['codex','owner','supervisor','tool']);
    for(const [pid] of entries) await wait(()=>{try{process.kill(Number(pid),0);return false;}catch(e){return e.code==='ESRCH'}});
  }
  console.log(mode,'released',leases.length,'proofs',proofs.length);
  run=undefined;
}
try{
  await assert.rejects(call('start',{...start,codexBinary:'/usr/bin/true'}));
  await assert.rejects(call('start',{...start,deployment:'/tmp/foreign.mjs'}));
  await assert.rejects(call('start',{...start,responsesUrl:'http://example.invalid/v1'}));
  const {responsesUrl:unused,...accountStart}=start;
  delete env.CODEX_HOME;
  try {
    await assert.rejects(call('start',accountStart),e=>{
      console.log('absent home',JSON.parse(e.stderr).code);
      return JSON.parse(e.stderr).code==='MISSING_LOGIN';
    });
    env.CODEX_HOME=join(base,'absent');
    await assert.rejects(call('start',accountStart),e=>JSON.parse(e.stderr).code==='MISSING_LOGIN');
    env.CODEX_HOME=join(base,'locked');
    mkdirSync(env.CODEX_HOME,{mode:0o700});
    chmodSync(env.CODEX_HOME,0);
    try {
      await assert.rejects(call('start',accountStart),e=>JSON.parse(e.stderr).code==='DENIED');
    } finally { chmodSync(env.CODEX_HOME,0o700); }
    env.CODEX_HOME=join(base,'outside');
    await assert.rejects(call('start',accountStart),e=>JSON.parse(e.stderr).code==='DENIED');
  } finally { env.CODEX_HOME=home; }
  const first=await call('start',start);
  assert.equal(first.shell,false);
  assert.deepEqual(first.tools,['project_read','project_check','project_write']);
  run=first.launch;
  assert.equal((await call('start',start)).created,false);
  await wait(()=>counts[0]===9&&counts[1]===3);
  await assert.rejects(call('start',{...start,requestId:'other'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  await assert.rejects(call('start',{...start,workspace:'managed',requestId:'active-block'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  const initial=await view(),a=initial.members[0],b=initial.members[1];
  assert.ok(a.session&&b.session&&a.session!==b.session);
  await call('interrupt',{run,member:a.id,expectedTurnId:a.activation,requestId:'one'});
  await wait(async()=>!(await view()).members[0].activation);
  const stopped=await call('interrupt',{run,member:a.id,expectedTurnId:a.activation,requestId:'one'});
  assert.equal(stopped.status,'confirmed');
  assert.equal(stopped.result.status,'confirmed');
  assert.equal((await view()).members[1].activation,b.activation);
  console.log('A interrupt confirmed; B still on original activation');
  assert.equal(readFileSync(join(cwd,'sum.json'),'utf8'),'1');
  allowB=true;
  await wait(async()=> (await view()).members[1].outcome==='settled');
  verify();
  assert.equal(readFileSync(join(base,'outside'),'utf8'),'preserve');
  mode='follow';
  const follow={run,member:b.id,message:'follow up',requestId:'two'};
  await call('send',follow);
  await wait(async()=>counts[1]===7&&(await view()).members[1].outcome==='settled'&&!(await view()).members[1].activation);
  assert.equal((await view()).run,initial.run);
  assert.equal((await view()).members[1].outcome,'settled');
  console.log('same Run and B session on follow-up; independent check green');
  assert.equal((await view()).members[1].session,b.session);
  assert.equal((await call('send',follow)).status,'confirmed');
  await close();
  mode='reopen';
  run=(await call('start',{...start,permission:'read-only',requestId:mode})).launch;
  await wait(async()=> (await view()).counts?.waiting===2);
  const replay=async()=>{
    const owners=()=>read(join(state,'control.sqlite'),'SELECT launch,pid,deadline FROM launches ORDER BY launch');
    const before=owners();
    const receipt=await call('start',start);
    assert.equal(receipt.created,false);
    assert.equal(receipt.launch,first.launch);
    assert.equal(receipt.deadline,first.deadline);
    assert.equal(receipt.state,'closed');
    assert.equal(receipt.run,initial.run);
    await assert.rejects(call('start',{...start,goal:'changed'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
    const ids=owners();
    assert.deepEqual(ids,before);
    assert.deepEqual(ids.map(x=>x.launch).sort(),[first.launch,second].sort());
    assert.equal(read(join(state,'pair.sqlite'),'SELECT launch FROM claims')[0].launch,second);
    console.log('old receipt replayed; current claim unchanged');
  };
  const second=run;
  const sessions=(await view()).members.map(x=>x.session);
  await replay();
  assert.equal((await view()).status,'open');
  assert.deepEqual((await view()).members.map(x=>x.session),sessions);
  verify();await close();
  await replay();
  mode='edge';
  run=(await call('start',{...start,requestId:mode,count:1})).launch;
  await wait(async()=> (await view()).counts?.waiting===1);
  assert.equal(step,checks.length+1);
  assert.ok(readFileSync(join(cwd,'edge.txt'),'utf8')===boundary);
  await close();
  mode='create';
  run=(await call('create',{...start,permission:'read-only',workspace:'borrowed',requestId:mode,count:0})).launch;
  await wait(async()=> (await view()).status==='open');
  await call('spawn',{run,requestId:'join',count:1});
  await wait(async()=> (await view()).counts?.waiting===1);
  await close();
  mode='managed';
  const managed={...start,workspace:'managed',permission:'read-only',requestId:'bad-seed',count:1};
  // Select only a valid seed and one symlink. Repair the selection, keeping the project and control root.
  const exclude=join(cwd,'.git','info','exclude');
  writeFileSync(exclude,'*\n!sum.json\n!link.txt\n');
  const bad=await call('start',managed);
  run=bad.launch;
  await wait(async()=> (await view()).status==='closed');
  const rejected=await view();
  assert.equal(rejected.reason,'DENIED');
  assert.equal(rejected.run,undefined);
  assert.equal(rejected.changes.at(-1).kind,'managed.preparation-failed-before-start');
  await wait(async()=> (await view()).readOnly===true);
  assert.equal(existsSync(join(state,run,'leases','leaf.sqlite')),false);
  console.log('managed seed rejected before allocation',rejected.reason);
  const retryBad=async()=>{
    const retry=await call('start',managed);
    assert.equal(retry.launch,bad.launch);
    assert.equal(retry.deadline,bad.deadline);
    assert.equal(retry.created,false);
    assert.equal(retry.state,'closed');
    await assert.rejects(call('start',{...managed,goal:'changed'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  };
  await retryBad();
  writeFileSync(exclude,'*\n!sum.json\n');
  run=(await call('start',{...managed,requestId:'fixed-seed'})).launch;
  assert.notEqual(run,bad.launch);
  await wait(async()=> (await view()).counts?.waiting===1);
  const copy=(await view()).resultDirectory;
  assert.notEqual(copy,cwd);
  assert.equal(readFileSync(join(copy,'sum.json'),'utf8'),'5');
  await retryBad();
  assert.equal((await view()).status,'open');
  await close();
  assert.equal(readFileSync(join(copy,'sum.json'),'utf8'),'5');
  console.log('managed retry preserved failed receipt and released replacement');
  mode='deadline';
  const expired={...managed,requestId:mode,timeMs:1};
  const early=await call('start',expired);
  run=early.launch;
  await wait(async()=> (await view()).status==='closed');
  const terminal=await view();
  assert.match(terminal.reason,/^expired$/i);
  assert.equal(terminal.run,undefined);
  assert.equal(terminal.changes.at(-1).kind,'managed.preparation-failed-before-start');
  const empty=join(state,run,'leases','leaf.sqlite');
  assert.equal(read(empty,'SELECT name FROM deployment').length,1);
  assert.equal(read(empty,'SELECT * FROM leases').length,0);
  run=(await call('start',{...managed,requestId:'after-deadline'})).launch;
  assert.notEqual(run,early.launch);
  await wait(async()=> (await view()).counts?.waiting===1);
  const original=await call('start',expired);
  assert.equal(original.created,false);
  assert.equal(original.launch,early.launch);
  assert.equal(original.deadline,early.deadline);
  await assert.rejects(call('start',{...expired,timeMs:5000}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  await close();
  console.log('expired before start, empty registry, recovered with original receipt intact');
  mode='helper-loss';
  run=(await call('start',{...start,permission:'read-only',requestId:mode,count:1})).launch;
  await wait(()=>lostReply && existsSync(lostReply+'.reply'));
  // The supervisor must notice helper exit before the three-second tool timeout.
  await wait(async()=> (await view()).members[0]?.outcome==='failed',2400);
  assert.equal((await view()).reason,'MEMBER_FAILED');
  assert.equal(existsSync(lostReply+'.result'),false);
  assert.equal(lossCalls,1);
  verify();await close();
  console.log('helper exit failed the member without a result; writer release witnessed');
  mode='timeout';
  const before=counts[0];
  run=(await call('start',{...start,permission:'read-only',requestId:mode,count:1,timeMs:4000,turnMs:2000})).launch;
  await wait(()=>counts[0]>before);
  await wait(async()=> (await view()).status==='closed');
  await close();
  mode='signed-out';
  writeFileSync(join(home,'config.toml'),'cli_auth_credentials_store="file"\ncheck_for_update_on_startup=false\nanalytics.enabled=false\n');
  const {responsesUrl, ...local} = start;
  run=(await call('start',{...local,permission:'read-only',requestId:mode,count:1})).launch;
  await wait(async()=> (await view()).reason==='MISSING_LOGIN');
  console.log('empty account rejected');
  await close();
  mode='pending';
  const pendingBefore=counts[0];
  run=(await call('start',{...managed,requestId:mode})).launch;
  await wait(()=>counts[0]>pendingBefore);
  await assert.rejects(call('start',{...managed,requestId:'active-managed'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  const path=join(state,run,'leases','leaf.sqlite');
  const db=new DatabaseSync(path);
  // Lock contention prevents the observer from committing an exit proof.
  db.exec('BEGIN IMMEDIATE');
  try {
    await call('close',{run});
    await pause(6700);
  } finally { db.exec('ROLLBACK'); db.close(); }
  await wait(async()=> (await view()).report?.resources==='pending',20000);
  await assert.rejects(call('start',{...start,requestId:'must-block'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  await assert.rejects(call('start',{...managed,requestId:'managed-block'}),e=>JSON.parse(e.stderr).code==='CONFLICT');
  const row=read(path,'SELECT state,writer,session FROM leases')[0];
  assert.ok(row.writer && row.session && row.state==='active');
  const owner=read(join(state,'control.sqlite'),'SELECT launch,pid FROM launches').find(x=>x.launch===run).pid;
  await wait(()=>{try{process.kill(owner,0);return false;}catch(e){return e.code==='ESRCH'}});
  const native=join(dirname(path),read(path,'SELECT resource FROM leases')[0].resource,'home','.anyswarm-native');
  const dir=join(native,readdirSync(native)[0]);
  const pids=Object.keys(JSON.parse(readFileSync(join(dir,row.writer+'.registered'),'utf8')));
  pids.push(readFileSync(join(dir,row.writer+'.ready'),'utf8'));
  for(const pid of pids) assert.throws(()=>process.kill(Number(pid),0),{code:'ESRCH'});
  console.log('missing exit proof: pending, takeover denied; recorded processes absent; retained',base);
  const ping=once(sentinel.stdout,'data',{signal:AbortSignal.timeout(2000)});
  sentinel.stdin.write('alive');assert.equal(String((await ping)[0]),'alive');
  console.log('caller and sibling alive');
} finally {
  server.closeAllConnections();server.close();sentinel.stdin.end();await exit;
  if(run){console.log('retained',base,run);try{if(mode!=='pending'){console.log((await view()).reason);await call('close',{run})}}catch{}}
  else rmSync(base,{recursive:true,force:true});
}
