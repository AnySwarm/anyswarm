import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startSwarm } from '@anyswarm/core';
import { prepareWorkspace, sessionProfile, type Workspace } from '@anyswarm/core/sessions';
import { deployment, freeSwarm } from '../examples/swarm-program/workspace/index.js';
import { workload, revision } from './workspace-input.js';

export const goal =
  'Repair two injected regressions in this AnySwarm checkout. planSwarm must convert positive seconds to milliseconds and report the same deadline in limits and effective. Keep all other units and caps working. Coordinate directly using shared project files, check the work of other peers, and leave one coherent fix. Do not change the acceptance tests or use outside files. The Host will rebuild and check the result after the team exits.';

const regression = `
import assert from 'node:assert/strict';
import { planSwarm } from '@anyswarm/core';
for(const [timeout,expected] of [['7s',7000],['11ms',11],['2m',120000],['1h',3600000],[123,123]]){
  const result=await planSwarm({profiles:{},timeout},async()=>{});
  assert.equal(result.limits.deadlineMs,expected);
  assert.equal(result.effective.deadlineMs,expected);
}
await assert.rejects(planSwarm({profiles:{},timeout:'7s',ceiling:{deadlineMs:6999}},async()=>{}));
`;
export function check(directory: string, log: string, broken = false) {
  assert.ok(!existsSync(join(directory, 'dist')), 'workload must start without build output');
  for (const args of [
    ['ci', '--ignore-scripts', '--no-fund', '--no-audit', '--prefer-offline'],
    ['run', 'build'],
  ]) {
    const result = spawnSync('npm', args, { cwd: directory, encoding: 'utf8', timeout: 120000 });
    writeFileSync(log, result.stdout + result.stderr, { flag: 'a' });
    assert.equal(result.status, 0, 'clean dependency install and build');
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', regression], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 10000,
  });
  writeFileSync(log, result.stdout + result.stderr, { flag: 'a' });
  assert.equal(result.status, broken ? 1 : 0, 'independent timeout regression');
  if (broken) assert.match(result.stderr, /7 !== 7000/);
  else
    writeFileSync(
      log,
      execFileSync(
        process.execPath,
        ['--test', 'dist/test/m21-author.test.js', 'dist/test/m21-deadline.test.js'],
        { cwd: directory, timeout: 30000 },
      ),
      { flag: 'a' },
    );
}
export async function inject(
  root: string,
  seed: Parameters<typeof prepareWorkspace>[0] & { kind: 'managed' },
) {
  const project = await prepareWorkspace(seed);
  for (const [file, from, to] of [
    ['src/run/swarm.ts', 's: 1000, m:', 's: 1, m:'],
    [
      'src/contracts/limits.ts',
      'requested[key] = limits[key];',
      "requested[key] = key === 'deadlineMs' ? 1 : limits[key];",
    ],
  ]) {
    const target = join(project.directory, file),
      source = readFileSync(target, 'utf8');
    assert.ok(source.includes(from));
    writeFileSync(target, source.replace(from, to));
  }
  writeFileSync(join(root, 'project-id'), project.id);
  return project;
}

// A deterministic application fixture. Each process independently races for the
// first edit. The second edit requires reading the first peer's new source.
export const script = `
const f=require('fs'),assert=require('assert/strict');
const wait=async fn=>{const end=Date.now()+45000;while(!fn()){
 if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,20));
}};
const participants=()=>f.readdirSync('.').filter(n=>n.startsWith('joined-')).length;
const claim=(path,value)=>{try{f.writeFileSync(path,value,{flag:'wx'});return true}
catch(e){if(e.code!=='EEXIST')throw e;return false}};
const publish=(path,value)=>{
 const tmp='.partial-'+path+'-'+require('crypto').randomUUID();
 f.writeFileSync(tmp,value,{flag:'wx'});
 f.renameSync(tmp,path);
};
const read=p=>f.readFileSync(p,'utf8');
const emit=x=>console.log(JSON.stringify(x));
require('readline').createInterface({input:process.stdin}).once('line',async line=>{
 process.stdin.destroy();const {self}=JSON.parse(line);
 emit({type:'session',backend:'script',sessionId:self.id,resumed:false});
 publish('joined-'+self.id,self.id);
 await wait(()=>participants()>=4);
 const units='src/run/swarm.ts',limits='src/contracts/limits.ts';
 if(claim('editor',self.id)){
   f.writeFileSync(units,read(units).replace('s: 1, m:', 's: 1000, m:'));
   publish('converted',self.id);
 }else{
   await wait(()=>f.existsSync('converted'));
   const author=read('converted');
   assert.ok(author && author!==self.id && read(units).includes('s: 1000, m:'));
   if(claim('dependent',self.id)){
     f.writeFileSync(limits,read(limits).replace("key === 'deadlineMs' ? 1 : limits[key]",'limits[key]'));
     publish('checked',author);
   }
   await wait(()=>participants()===5 && f.existsSync('checked'));
   assert.ok(read(limits).includes('requested[key] = limits[key];'));
 }
 emit({type:'final',text:'done'});
});
`;
export async function scripted(root: string, project: Workspace, image?: string) {
  const environment = deployment(root, image);
  const worker = sessionProfile({
    environment,
    workspaces: { project },
    command: { command: image ? '/usr/bin/node' : process.execPath, args: ['-e', script] },
    settings: {
      backend: 'script',
      model: 'none',
      workspace: 'writable',
      effort: 'none',
      apiKey: 'unused',
      baseUrl: 'http://localhost',
    },
  });
  const run = await startSwarm(
    { profiles: { worker }, timeout: '120s', cleanupMs: 60000, maxCleaning: 1, maxConcurrent: 4 },
    freeSwarm(goal),
  );
  const report = await run.result();
  writeFileSync(join(root, 'record.json'), await run.exportRecord());
  writeFileSync(join(root, 'report.json'), JSON.stringify(report));
  assert.equal(report.outcome, 'completed', JSON.stringify(report.problem));
  assert.equal(report.resources, 'released');
  const read = (name: string) => readFileSync(join(project.directory, name), 'utf8');
  assert.equal(read('editor'), read('checked'));
  assert.notEqual(read('editor'), read('dependent'));
  assert.equal(readdirSync(project.directory).filter(n => n.startsWith('joined-')).length, 5);
  check(project.directory, join(root, 'final.log'));
  console.log(
    JSON.stringify({
      mode: image ? 'docker' : 'local',
      revision,
      resources: report.resources,
      participants: 5,
      dependentEdit: true,
      checks: 'passed',
    }),
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const image = process.env.ENVIRONMENT_PROBE_IMAGE;
  assert.ok(image);
  const base = resolve(process.argv[2]);
  const seed = workload(base);
  check(seed.directory, join(base, 'baseline.log'));
  for (const mode of ['broken', 'local', 'docker']) {
    const root = mkdtempSync(join(base, mode + '-'));
    const project = await inject(root, { kind: 'managed', root: join(root, 'projects'), seed });
    if (mode === 'broken') check(project.directory, join(root, 'broken.log'), true);
    else await scripted(root, project, mode === 'docker' ? image : undefined);
  }
}
