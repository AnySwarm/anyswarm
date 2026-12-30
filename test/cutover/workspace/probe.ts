import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startSwarm, openRecord, type Member } from '@anyswarm/core';
import {
  prepareWorkspace,
  sessionProfile,
  type ExecutionEnvironment,
  type WorkspaceMeter,
} from '@anyswarm/core/sessions';
import type { Lease } from '../../../src/contracts/ports.js';

// Only the turn label and protocol barriers cross the controller. The random
// pathname, challenge and response never leave the filesystem.
const worker = `
const f=require('node:fs'), {randomUUID}=require('node:crypto'), a=require('node:assert/strict');
const home=process.env.HOME+'/marker';
const read=p=>f.readFileSync(p,'utf8');
const publish=(path,value)=>{const tmp=randomUUID();f.writeFileSync(tmp,value);f.renameSync(tmp,path)};
const wait=async fn=>{const end=Date.now()+Number(process.env.WAIT);while(Date.now()<end){
  const result=fn();if(result)return result;await new Promise(r=>setTimeout(r,15));
}throw Error('deadline')};
const send=frame=>console.log(JSON.stringify(frame));
require('readline').createInterface({input:process.stdin}).once('line',async line=>{
  process.stdin.destroy();
  const {prompt:p,self}=JSON.parse(line);
  send({type:'session',backend:'probe',sessionId:self.id,resumed:p==='again'});
  if(p==='again'){
    a.equal(read(home),'B');a.equal(read('verified'),'yes');publish('continued','ok');
  }else{
    f.writeFileSync(home,p,{flag:'wx'});
    if(p==='A'){
      const name='challenge-'+randomUUID(), value=randomUUID();
      publish(name,value);
      await wait(()=>f.existsSync('reply'));
      a.equal(read('reply'),value+'-answer');a.equal(read(home),'A');publish('verified','yes');
    }else if(p==='B'){
      const name=await wait(()=>f.readdirSync('.').find(n=>n.startsWith('challenge-')));
      const fd=f.openSync('partial','wx');f.writeSync(fd,'start');
      send({type:'event',name:'writing',data:null});
      await wait(()=>f.existsSync('export-denied'));f.writeSync(fd,'end');f.closeSync(fd);
      publish('reply',read(name)+'-answer');await wait(()=>f.existsSync('verified'));a.equal(read(home),'B');
    }else{a.equal(read('host'),'edited');a.equal(read('continued'),'ok');}
  }
  send({type:'final',text:'ok'});
});
`;

export interface Driver {
  environment: ExecutionEnvironment;
  node: string;
  inventory(count: number): Promise<void>;
  meter?: WorkspaceMeter;
}

export async function probe(driver: Driver, root: string, wait = 10000) {
  const { environment, node, inventory, meter } = driver;
  const project = await prepareWorkspace({ kind: 'managed', root, meter });
  const { directory } = project;
  const live = new Set<Lease>();
  let allocations = 0;
  const provider = environment.provider;
  let denied = false;
  const observed: ExecutionEnvironment = {
    ...environment,
    async execute(lease, command, io) {
      return environment.execute(lease, command, {
        ...io,
        async onLine(line) {
          if (JSON.parse(line).name === 'writing') {
            const other = [...live].find(l => l.resourceKey !== lease.resourceKey)!;
            await assert.rejects(environment.readFile(other, 'partial', 100), { code: 'DENIED' });
            writeFileSync(join(directory, 'export-denied'), '');
            denied = true;
          }
          return io.onLine(line);
        },
      });
    },
    provider: {
      ...provider,
      async allocateInWorkspace(...args) {
        const lease = await provider.allocateInWorkspace!(...args);
        live.add(lease);
        allocations++;
        return lease;
      },
      async release(lease, req) {
        const status = await provider.release(lease, req);
        if (status === 'released')
          for (const l of live) if (l.resourceKey === lease.resourceKey) live.delete(l);
        return status;
      },
    },
  };
  const options = (binding: typeof project) => ({
    profiles: {
      peer: sessionProfile({
        environment: observed,
        workspaces: { project: binding },
        command: { command: node, args: ['-e', worker], env: { WAIT: String(wait) } },
        settings: {
          backend: 'probe',
          model: 'no-model',
          effort: 'none',
          baseUrl: 'http://localhost',
          apiKey: 'no-secret',
          workspace: 'writable',
        },
      }),
    },
    timeout: '90s' as const,
    cleanupMs: 20000,
    maxCleaning: 1,
  });
  const spec = (name: string) => ({ name, profile: 'peer', workspace: 'project', prompt: name });
  let first!: Member,
    second!: Member,
    continued = false;
  const settled = new Set<string>();
  await inventory(0);
  const run = await startSwarm(options(project), {
    name: 'exchange',
    async setup(s) {
      [first, second] = await Promise.all([s.spawn(spec('A')), s.spawn(spec('B'))]);
      await inventory(2);
    },
    async onEvent(s, e) {
      if (e.kind !== 'settled') return;
      if (e.agent.name === 'C') return s.finish('done');
      if (continued) {
        await s.stop(second);
        await inventory(0);
        assert.equal(live.size, 0);
        assert.ok(readdirSync(directory).includes('verified'));
        assert.equal(readFileSync(join(directory, 'continued'), 'utf8'), 'ok');
        writeFileSync(join(directory, 'host'), 'edited');
        assert.equal(allocations, 2);
        await inventory(0);
        await s.spawn(spec('C'));
        return;
      }
      settled.add(e.agent.name);
      if (settled.size === 2) {
        await s.stop(first);
        await inventory(1);
        continued = true;
        await s.input(second, 'again');
      }
    },
  });
  const report = await settledReport(run);
  await inventory(0);
  assert.equal(report.resources, 'released');
  assert.equal(report.outcome, 'completed', JSON.stringify(report.problem));
  assert.equal(report.result, 'done');
  assert.ok(denied);
  assert.equal(report.inventory?.projects?.[0]?.state, 'preserved');
  const bytes = await run.exportRecord();
  const text = new TextDecoder().decode(bytes);
  for (const secret of [root, 'no-secret', 'challenge-']) assert.ok(!text.includes(secret));
  const record = JSON.parse(text);
  const verdict = () => openRecord(Buffer.from(JSON.stringify(record))).verify();
  assert.notEqual(verdict().verdict, 'violated', JSON.stringify(verdict()));
  record.report.inventory.projects[0].state = 'pending';
  assert.equal(verdict().verdict, 'violated');
  delete record.report.inventory.projects;
  assert.notEqual(verdict().verdict, 'violated');
  const reopened = await prepareWorkspace({ kind: 'managed', root, id: project.id });
  const next = await startSwarm({ ...options(reopened), until: 'initial-turns' }, async s => {
    await s.spawn(spec('D'));
  });
  const last = await settledReport(next);
  assert.equal(last.outcome, 'completed');
  assert.equal(last.resources, 'released');
  assert.equal(allocations, 4);
  await inventory(0);
  assert.equal(live.size, 0);
  assert.equal(readFileSync(join(directory, 'host'), 'utf8'), 'edited');
  return { allocations, projects: report.inventory?.projects, modelRequests: 0 };
}

async function settledReport(run: Awaited<ReturnType<typeof startSwarm>>) {
  try {
    return await run.result();
  } finally {
    await run.stop();
    const final = await run.reconcile();
    assert.equal(final.resources, 'released', 'retain storage for reconciliation');
  }
}
