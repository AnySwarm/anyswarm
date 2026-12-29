import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
import {setup} from './fixture.js';

test('CLI discovery crosses to MCP from subdirectories; reverse launch needs no model',{timeout:20000},async t=>{
 const h=setup(t);await h.start();const first=await h.wait(v=>v.counts?.waiting===1);const sub=join(h.cwd,'sub');mkdirSync(sub);
 const {rpc,tool}=h.mcp(sub);await rpc.request('initialize',{});const tools:any=await rpc.request('tools/list',{});assert.equal(tools.tools.length,9);
 const seen=await tool('inspect',{run:first.launch});assert.equal(seen.run,first.run);assert.equal(seen.deadline,first.deadline);assert.equal(seen.members[0].session,first.members[0].session);
 await tool('close',{run:first.launch,requestId:'mcp-close'});await h.wait(v=>v.status==='closed');
 const second=await tool('create',{requestId:'mcp-create',goal:'open team',timeMs:5000,count:0});h.setLaunch(second.launch);
 const fromCli=await h.wait(v=>v.status==='open');assert.equal(fromCli.launch,second.launch);assert.equal(fromCli.members.length,0);
});

test('preparation is observable and cancellable during a real 30-second startup delay',{timeout:10000},async t=>{
 const h=setup(t);await h.start({goal:'STARTUP_DELAY'});await h.wait(v=>v.status==='starting');const started=performance.now();
 await h.call('close',{requestId:'cancel-preparation'});const done=await h.wait(v=>v.status==='closed');assert.ok(performance.now()-started<2000);assert.equal(done.reason,'cancelled');assert.equal(done.run,undefined);
});

test('scope redirect fences busy and queued work, retires writer, then replaces it',{timeout:15000},async t=>{
 const h=setup(t);await h.start({goal:'BLOCK'});const busy=await h.wait(v=>v.counts?.active===1&&v.members[0].session);const old=busy.members[0];
 await h.call('send',{requestId:'obsolete',member:old.id,message:'obsolete queued work'});await pause(100);
 await h.call('send',{requestId:'redirect',message:'new scope',redirect:true,expectedRevision:0});
 const next=await h.wait(v=>v.revision===1&&v.members.length===2&&v.counts.waiting===1);assert.equal(next.members[0].status,'stopped');assert.equal(next.members[1].confirmedRevision,1);
 const proof=readFileSync(join(h.cwd,'proof'),'utf8');assert.equal(proof.includes(old.id),false);assert.equal(proof.trim(),next.members[1].id);
 const interrupted=await h.call('interrupt',{requestId:'stale',member:old.id,expectedTurnId:old.activation});await pause(100);
 const retry=await h.call('interrupt',{requestId:'stale',member:old.id,expectedTurnId:old.activation});assert.equal(retry.result.error,'CONFLICT');assert.equal(interrupted.status,'pending');
});

test('dirty files, concurrent user edits, zero members and a new join preserve one borrowed tree',{timeout:15000},async t=>{
 const h=setup(t);writeFileSync(join(h.cwd,'dirty'),'initial user edit');writeFileSync(join(h.cwd,'untracked'),'keep');await h.start();let view=await h.wait(v=>v.counts?.waiting===1);
 writeFileSync(join(h.cwd,'dirty'),'concurrent user edit');await h.call('stop',{member:view.members[0].id});view=await h.wait(v=>v.counts.stopped===1);
 await h.call('spawn',{count:1});view=await h.wait(v=>v.members.length===2&&v.counts.waiting===1);assert.equal(view.resultDirectory,h.cwd);
 assert.equal(readFileSync(join(h.cwd,'dirty'),'utf8'),'concurrent user edit');assert.equal(readFileSync(join(h.cwd,'untracked'),'utf8'),'keep');
});

test('managed launch imports once, preserves the original and retains the result project',{timeout:15000},async t=>{
 const h=setup(t);writeFileSync(join(h.cwd,'source'),'user source');await h.start({workspace:'managed'});const view=await h.wait(v=>v.counts?.waiting===1);
 assert.notEqual(view.resultDirectory,h.cwd);assert.equal(readFileSync(join(view.resultDirectory,'source'),'utf8'),'user source');assert.equal(existsSync(join(h.cwd,'proof')),false);
 writeFileSync(join(view.resultDirectory,'result'),'retained');await h.call('close');await h.wait(v=>v.status==='closed');assert.equal(readFileSync(join(view.resultDirectory,'result'),'utf8'),'retained');
});

test('owner loss leaves a read-only snapshot and never replays unknown mutations',{timeout:15000},async t=>{
 const h=setup(t);const launch=await h.start();const view=await h.wait(v=>v.counts?.waiting===1);const db=new DatabaseSync(join(h.state,'control.sqlite'));const row=db.prepare('SELECT pid FROM launches WHERE launch=?').get(launch.launch) as any;db.close();process.kill(row.pid,'SIGKILL');await pause(100);
 const offline=await h.call('inspect');assert.equal(offline.status,'unreachable');assert.equal(offline.readOnly,true);assert.equal(offline.run,view.run);
 await assert.rejects(h.call('send',{requestId:'lost',message:'never replay'}));assert.equal(readFileSync(join(h.cwd,'proof'),'utf8').trim().split('\n').length,1);
});

test('sibling worktrees are distinct and multiple launches require a choice',{timeout:20000},async t=>{
 const h=setup(t);await h.start();await h.wait(v=>v.status==='open');const sibling=join(h.root,'sibling');mkdirSync(sibling);execFileSync('git',['init','--quiet',sibling]);
 const empty=await h.call('list',{},sibling);assert.equal(empty.runs.length,0);
 const second=await h.call('create',{requestId:'empty',goal:'second',timeMs:3000});await assert.rejects(h.call('inspect'));await h.call('close',{run:second.launch});
});
