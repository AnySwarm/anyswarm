import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openOrca } from '../src/native/orca.js';
import type { SessionEvent } from '../src/native/contracts.js';

const fakeOrca = `#!/usr/bin/env node
const args = process.argv.slice(2);
const body = require('node:fs').readFileSync(0, 'utf8');
require('node:fs').appendFileSync('log', JSON.stringify({args,body}) + '\\n');
const dispatchId = args[args.indexOf('--dispatch')+1];
const answer = result => console.log(JSON.stringify({ok:true,result}));
switch (args[1]) {
  case 'worker-start':
    if (body === 'lost') { console.log('malformed'); break; }
    if (body === 'settled') return answer({state:'ready',dispatchId:'d8'});
    if (body === 'uncertain') { console.log(JSON.stringify({ok:false,result:{state:'outcome_unknown',dispatchId:'d4'}})); process.exitCode = 1; break; }
    answer({state:'starting',dispatchId:body==='unknown'?'d3':body==='modern'?'d5':body==='missing'?'d6':body==='mismatch'?'d7':'d1'});
    // A starting worker may be live even before it reports ready.
    process.exitCode = 1;
    break;
  case 'worker-show':
    if (['d5','d6','d7'].includes(dispatchId)) answer({dispatch:{id:dispatchId,status:'completed',runId:'run_'+dispatchId,taskId:'task_1',assigneeHandle:'term_1'}});
    else answer({dispatch:{id:dispatchId,status:'completed'},lastReport:'checked'});
    break;
  case 'task-list':
    if (args.includes('run_d6')) process.exit(1);
    answer({tasks:['other','task_1'].map(id => ({id, result: JSON.stringify({
      provenance:'worker_report', reportedBy:args.includes('run_d7')?'term_other':'term_1', body:id === 'task_1' ? 'observed' : 'unrelated',
    })}))});
    break;
  case 'send':
    if (body === 'fresh') return answer({followUpOf:'d1',delivery:'started_fresh',state:'ready',dispatchId:'d9'});
    if (body === 'lost') { answer({followUpOf:'d1', delivery:'follow_up',state:'starting'}); break; }
    answer({followUpOf:'d1', delivery:'follow_up',state:'ready',dispatchId:'d2'});
    break;
  case 'worker-release':
    answer({dispatchId,state:require('node:fs').existsSync('retry')?'already_released':'release_pending'});
    require('node:fs').writeFileSync('retry','');
    break;
  case 'worker-stop':
    if (dispatchId === 'd8') return answer({dispatchId,state:'succeeded',alreadySettled:true,processAction:'none'});
    answer({state:dispatchId==='d3'?'stop_unknown':'stopped',dispatchId});
    break;
  default: process.exitCode = 1;
}
`;

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'free-orca-'));
  await writeFile(join(cwd, 'orca'), fakeOrca, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = cwd + ':' + path;
  t.after(async () => {
    process.env.PATH = path;
    await rm(cwd, { recursive: true, force: true });
  });
  const events: SessionEvent[] = [];
  const session = await openOrca({
    cwd, shared: cwd, run: 'r1', member: 'a1', model: 'my-model', event: event => events.push(event),
  });
  const logs = async () => (await readFile(join(cwd, 'log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { events, session, logs };
}

test('Orca uses the current issue workspace and follows a new dispatch without consuming coordinator mail', async t => {
  const { events, session, logs } = await fixture(t);
  const goal = 'user goal\n--model xyz';
  await session.send(goal);
  for (let n = 0; n < 600 && events.at(-1)?.type !== 'idle'; n++)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(events, [
    { type: 'started', session: 'd1' }, { type: 'output', text: 'checked' }, { type: 'idle' },
  ]);
  await session.send('next');
  await session.stop();
  await session.stop();
  const requests = await logs();
  assert.deepEqual(requests[0].args, [
    'orchestration', 'worker-start', '--spec-file', '-', '--worktree', 'current', '--agent', 'codex',
    '--model', 'my-model', '--json',
  ]);
  assert.equal(requests[0].body, goal);
  const followup = requests.find(r => r.args[1] === 'send');
  assert.ok(followup.args.includes('dispatch:d1'));
  assert.equal(followup.body, 'next');
  assert.ok(events.some(r => r.type === 'started' && r.session === 'd2'));
  assert.deepEqual(requests.filter(r => r.args[1] === 'worker-stop').map(r => r.args[3]), ['d2']);
  assert.ok(!requests.some(r => r.args[1] === 'check'));
});

test('Orca never silently maps interrupt to destruction or reports an unknown stop as clean', async t => {
  const { session } = await fixture(t);
  await session.send('unknown');
  await assert.rejects(session.interrupt(), /interrupt/);
  await assert.rejects(session.stop(), /unconfirmed/);
});

test('Orca retains an uncertain launch handle for scoped cleanup', async t => {
  const { session, logs } = await fixture(t);
  await assert.rejects(session.send('uncertain'), /start unconfirmed/);
  await session.stop();
  assert.ok((await logs()).some(row => row.args[1] === 'worker-stop' && row.args[3] === 'd4'));
});

test('Orca does not confirm cleanup after a lost initial admission', async t => {
  const { session, logs } = await fixture(t);
  await assert.rejects(session.send('lost'), /unconfirmed/);
  await assert.rejects(session.send('retry'), /worker-list/);
  await assert.rejects(session.stop(), /worker-list/);
  assert.deepEqual((await logs()).map(row => row.args[1]), ['worker-start']);
});

test('Orca stops the known worker but keeps a lost follow-up unconfirmed', async t => {
  const { session, logs, events } = await fixture(t);
  await session.send('first');
  await assert.rejects(session.send('lost'), /worker-list/);
  await assert.rejects(session.stop(), /worker-list/);
  await assert.rejects(session.stop(), /worker-list/);
  assert.equal(events.at(-1)?.type, 'failed');
  assert.deepEqual((await logs()).filter(row => row.args[1] === 'worker-stop').map(row => row.args[3]), ['d1']);
});

test('Orca reads the matching worker report when worker-show omits the body', async t => {
  const { events, session, logs } = await fixture(t);
  await session.send('modern');
  for (let n = 0; n < 250 && events.at(-1)?.type !== 'idle'; n++)
    await new Promise(resolve => setTimeout(resolve, 20));
  await session.stop();
  assert.deepEqual(events.filter(e => e.type === 'output'), [{ type: 'output', text: 'observed' }]);
  assert.ok((await logs()).some(r => r.args.join(' ') === 'orchestration task-list --run run_d5 --full --json'));
});

for (const scenario of ['missing', 'mismatch']) {
  test('Orca keeps completion without exposing a ' + scenario + ' report', async t => {
    const { events, session } = await fixture(t);
    await session.send(scenario);
    for (let n = 0; n < 250 && events.at(-1)?.type !== 'idle'; n++)
      await new Promise(resolve => setTimeout(resolve, 20));
    await session.stop();
    assert.deepEqual(events.map(e => e.type), ['started', 'idle']);
  });
}

test('Orca settled workers require confirmed release', async t => {
  const { session } = await fixture(t);
  await session.send('settled');
  await assert.rejects(session.stop(), /release/i);
  await session.stop();
});

test('Orca discloses replacement when a follow-up starts fresh', async t => {
  const { session } = await fixture(t);
  await session.send('initial');
  const receipt = await session.send('fresh');
  await session.stop();
  assert.deepEqual(receipt, { delivery: 'started_fresh', previousSession: 'd1', session: 'd9' });
});
