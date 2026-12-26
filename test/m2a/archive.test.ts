import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePackageArchive, execute } from '../fixtures/notes-installed-package.js';

test('L11: a fresh consumer of the tarball can launch and reap a real child without the checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'program-child-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(dir);
  const root = join(dir, 'node_modules/@anyswarm/core');
  await mkdir(root, { recursive: true });
  await execute('tar', ['-xzf', archive, '--strip-components=1', '-C', root]);
  const child = `const rl=require("node:readline").createInterface({input:process.stdin});
    rl.once('line', line=>{
      const role=JSON.parse(line);
      console.log(JSON.stringify({method:'invoke',args:[role.bindings[0].medium,'append',{topic:'done',data:42},{requestId:'result'}]}));
      rl.once('line', reply=>process.exit(JSON.parse(reply).ok?0:1));
    });`;
  const { stdout } = await execute(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {createHost} from '@anyswarm/core/run';
    import {openRecord} from '@anyswarm/core/analysis';
    import {directoryProvider,processExecutor,codexExecutor} from '@anyswarm/core/process';
    const root=process.cwd()+'/workers', id=requestId=>({requestId});
    const provider=directoryProvider({root});
    codexExecutor({root,binary:process.execPath,medium:'m',topic:'done'});
    const executor=processExecutor({root,command:process.execPath,args:['-e', ${JSON.stringify(child)}]});
    const h=await createHost({profiles:{worker:{provider,executor}}}).start({
      name:'test',async setup(env){
        const m=await env.mount('m',{ownership:'owned',adapter:'m1.stream',config:{topics:['done']}},id('mount'));
        const a=await env.spawn({name:'a',profile:'worker'},id('spawn'));
        await env.bind(a,m,[{topic:'done',ops:['append']}],{requestId:'grant',ifVersion:0});
        await env.finishOn({medium:m,topic:'done'},id('finish'));
        await env.activate(a,42,id('input'));
      }},null,{maxMembers:1,maxConcurrent:1,maxQueue:1,maxActivations:1,maxRedeliveries:0,maxSubscriptions:0,deadlineMs:8000,turnMs:4000},id('run'));
    const r=await h.result();
    console.log(JSON.stringify([r.outcome,r.execution,r.resources,openRecord(await h.exportRecord()).verify().verdict]));
  `,
    ],
    { cwd: dir, timeout: 15000 },
  );
  assert.deepEqual(JSON.parse(stdout), ['completed', 'stopped', 'released', 'consistent']);
});
