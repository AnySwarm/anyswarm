import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCompiler, verifyCompilerHistory } from '../../../examples/swarm-program/expressiveness/compiler.js';

test('expressiveness Git compiler competes, reselects, integrates and clears locks', async()=>{
  const result=await runCompiler();
  assert.equal(result.report.outcome,'completed');
  assert.equal(result.report.resources,'released');
  assert.equal(result.checked,19);
  assert.equal(new Set(result.events.filter(e=>e.kind==='claimed').map(e=>e.actor)).size,3);
  assert.ok(result.events.filter(e=>e.kind==='rejected').length>=2);
  verifyCompilerHistory(result.events);
  const forged=structuredClone(result.events);
  forged.find(e=>e.kind==='published')!.actor='unrelated';
  assert.throws(()=>verifyCompilerHistory(forged),/holder/);
});

test('expressiveness standalone compiler checker accepts the fixture and rejects a missing module', async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const {compilerCheckerSource,compilerScaffold,compilerSources}=await import('../../../examples/swarm-program/expressiveness/compiler.js');
 const dir=await mkdtemp(join(tmpdir(),'compiler-check-'));
 try{
   for(const [name,source] of Object.entries(compilerSources)) await writeFile(join(dir,name+'.mjs'),source);
   await writeFile(join(dir,'compile.mjs'),compilerScaffold);
   await writeFile(join(dir,'verify.mjs'),compilerCheckerSource);
   const command=promisify(execFile);
   const {stdout}=await command(process.execPath,[join(dir,'verify.mjs'),dir]);
   assert.equal(JSON.parse(stdout).checked,19);
   await rm(join(dir,'lexer.mjs'));
   await assert.rejects(command(process.execPath,[join(dir,'verify.mjs'),dir]));
 }finally{await rm(dir,{recursive:true,force:true});}
});
