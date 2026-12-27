import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { createHost } from '../../src/run/index.js';
import { directoryProvider, processExecutor } from '../../src/process/index.js';
import type { AgentPort, SafetyEnvelope, Setup } from '../../src/contracts/sdk.js';

export const id = (requestId: string) => ({ requestId });
export const limits: SafetyEnvelope = {
  maxMembers: 1,
  maxConcurrent: 1,
  maxQueue: 3,
  maxActivations: 8,
  maxSubscriptions: 1,
  maxRedeliveries: 2,
  turnMs: 10_000,
  deadlineMs: 40_000,
};
export async function setup(s: Setup, _: null) {
  const board = await s.mount(
    'board',
    { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['inputs', 'log', 'done'] } },
    id('mount'),
  );
  const a = await s.spawn({ name: 'worker', profile: 'worker' }, id('spawn'));
  await s.bind(
    a,
    board,
    [
      { topic: 'inputs', ops: ['read', 'subscribe'] },
      { topic: 'log', ops: ['append'] },
      { topic: 'done', ops: ['append'] },
    ],
    { requestId: 'grant', ifVersion: 0 },
  );
  await s.wakeOn(a, { source: { medium: board, topic: 'inputs' }, after: 'now' }, id('sub'));
  await s.finishOn({ medium: board, topic: 'done' }, id('finish'));
  for (let i = 1; i <= 2; i++) await s.invoke(board, 'append', { topic: 'inputs', data: i }, id('seed' + i));
}
export function worker(dir: string, crash: boolean) {
  return scriptExecutor(async (p: AgentPort) => {
    if (p.cause.kind !== 'change') throw Error();
    const w = p.cause.wake;
    const page = await p.changes(w, { limit: 1 });
    const n = page.items[0].data;
    const response = await p.invoke(w.source.medium, 'append', { topic: 'log', data: n }, id('item-' + n));
    const status = await p.lookup(id('item-' + n));
    appendFileSync(
      join(dir, 'observed'),
      JSON.stringify({ n, operationId: response.operationId, lookup: status.operationId }) + '\n',
    );
    if (n === 2 && crash) process.kill(process.pid, 'SIGKILL');
    await p.ack(w.subscription, page.proof, id('ack-' + p.activation.id));
    if (n === 2) await p.invoke(w.source.medium, 'append', { topic: 'done', data: n }, id('complete'));
  });
}

export function processProfile(dir: string) {
  const root = join(dir, 'leases');
  // The replacement uses the same physical workspace. Only the supervisor can
  // release its writer reservation after the old Host loses its control pipe.
  const command = `const fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});
 rl.once('line', line=>{
   const ctx=JSON.parse(line);
   if(!fs.existsSync('marker')){
     fs.writeFileSync('marker','admitted');
     fs.writeFileSync(process.env.BARRIER,String(process.pid));
     setInterval(()=>{},1000);
     return;
   }
   console.log(JSON.stringify({method:'invoke',args:[ctx.bindings[0].medium,'append',{topic:'done',data:1},{requestId:'final'}]}));
   rl.once('line',()=>process.exit(0));
 });`;
  return {
    provider: directoryProvider({ root }),
    executor: processExecutor({
      root,
      command: process.execPath,
      args: ['-e', command],
      env: { BARRIER: join(dir, 'barrier') },
    }),
  };
}
if (process.argv[2] === '--crash-fixture') {
  const [dir, mode] = process.argv.slice(3);
  const profile = mode === 'process' ? processProfile(dir) : { provider: localProvider(), executor: worker(dir, true) };
  const host = createHost({ profiles: { worker: profile }, durable: true, version: 'v1', directory: dir });
  const handle = await host.start(
    {
      name: 'durable',
      async setup(env) {
        appendFileSync(join(dir, 'setups'), '1');
        await setup(env, null);
      },
    },
    null,
    {
      ...limits,
      ...(mode === 'budget' ? { maxActivations: 2 } : {}),
      ...(mode === 'deadline' ? { deadlineMs: 1200 } : {}),
    },
    id('run'),
  );
  writeFileSync(join(dir, 'run'), JSON.stringify(handle.run));
  if (mode === 'process') {
    const timer = setInterval(() => {
      if (existsSync(join(dir, 'barrier'))) {
        clearInterval(timer);
        process.kill(process.pid, 'SIGKILL');
      }
    }, 10);
  }
  await handle.result();
  process.exitCode = 2;
}
