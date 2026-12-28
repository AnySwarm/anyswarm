import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceDigest } from '../../../benchmarks/expressiveness/checkpoint.js';
import { deliveries } from '../../../benchmarks/expressiveness/checks/continuous.js';
import { returnedInTurn } from '../../../benchmarks/expressiveness/checks/transport.js';
import { verifyWorkspace } from '../../../benchmarks/expressiveness/checks/workspace.js';
import type { Call } from '../../../benchmarks/expressiveness/checks/types.js';
import { digestFile, installed, save } from '../../../benchmarks/expressiveness/registry.js';
import { describeTrial } from '../../../benchmarks/expressiveness/sample.js';
import type { Sample } from '../../../benchmarks/expressiveness/runner.js';
import { sha256 } from '../../../benchmarks/expressiveness/route.js';

test('an independently frozen consumer rejects replaced SDK, application or verifier bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stage-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files: Record<string, string> = {};
  for (const name of ['node_modules/@anyswarm/core/package.json','examples/swarm-program/expressiveness/index.js',
    'benchmarks/expressiveness/cli.js','benchmarks/expressiveness/evaluation/run.py']) {
    const path = join(dir, name);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, name);
    files[name] = await digestFile(path);
  }
  await save(join(dir, 'stage.json'), { revision:'1'.repeat(40), archiveSha256:'2'.repeat(64), files });
  const before = await installed(dir);
  for (const name of Object.keys(files)) {
    await writeFile(join(dir, name), 'tampered');
    await assert.rejects(installed(dir), /file changed/);
    await writeFile(join(dir, name), name);
  }
  assert.deepEqual(await installed(dir), before);
});

test('using a snapshot after cutoff or swapping even an older snapshot invalidates the delivery', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'snapshots-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agents = ['a','b','c','d'];
  const sample = { plan: describeTrial('L2'), run: { startedAt: 2, durationMs: 1000,
    events: agents.map(id => ({ type: 'input', agent: { id } })) }, checkpoints: [] } as unknown as Sample;
  for (const [i, agent] of ['a',...agents].entries()) {
    const path = join(directory, String(i));
    await mkdir(path);
    await writeFile(join(path,'compile.sh'), String(i));
    const digest = await sourceDigest(path);
    const target = join(directory, 'snapshots', digest);
    await mkdir(target, { recursive:true });
    await writeFile(join(target,'compile.sh'), String(i));
    sample.checkpoints.push({ agent, digest, at: 20+i });
  }
  const original = await deliveries(sample, directory);
  assert.equal(original.length,4);
  assert.equal(original[0].source, join(directory,'snapshots',sample.checkpoints[1].digest));
  sample.checkpoints[4].at = 1003;
  await assert.rejects(deliveries(sample, directory), /outside/);
  sample.checkpoints[4].at = 24;
  await writeFile(join(directory,'snapshots',sample.checkpoints[0].digest,'compile.sh'), 'modified');
  await assert.rejects(deliveries(sample, directory), /contents changed/);
});

test('a matching response digest cannot be borrowed from another activation or before a tool returns', () => {
  const call: Call = { seq: 1, replySeq: 2, activation: 'turn', agent: 'reader', role: 'peer',
    name: 'board_read', input: {}, result: [{ id: 'peer' }] };
  const action = {id:'native-call'};
  const receipt = {id:action.id, digest:sha256(JSON.stringify(call.result))};
  const base = { status:'completed', activation:call.activation, agent:call.agent };
  const sample = { run:{ events:[{seq:2,at:6}] }, requests:[
    {...base,started:1,actions:[action],results:[]}, {...base,started:7,actions:[],results:[receipt]},
  ] } as unknown as Sample;
  assert.ok(returnedInTurn(sample,call));
  sample.requests[1].activation='other';
  assert.equal(returnedInTurn(sample,call),false);
  sample.requests[1].activation='turn';
  sample.requests[1].started=3;
  assert.equal(returnedInTurn(sample,call),false);
  sample.requests[1].started=7;
  sample.requests[0].actions[0].id='unrelated';
  assert.equal(returnedInTurn(sample,call),false);
});

test('a claimed teardown without stop and independent absence does not count as release', () => {
  const resource = {resourceId:'remote', identity:'lease',provider:'docker-environment-v1'};
  const sample = {plan:describeTrial('B'),run:{resources:[{status:'allocated'}]},workspace:{
    remote:['allocated','stopped','released'].map(kind=>({...resource,kind})), absent:['remote'],
    imageId:'image',candidateDigest:'archive',networkRemoved:true,
  }} as unknown as Sample;
  verifyWorkspace(sample,'archive','image');
  sample.workspace.absent=[];
  assert.throws(()=>verifyWorkspace(sample,'archive','image'),/unconfirmed/);
  sample.workspace.absent=['remote'];
  sample.workspace.remote.splice(1,1);
  assert.throws(()=>verifyWorkspace(sample,'archive','image'),/unconfirmed/);
});
