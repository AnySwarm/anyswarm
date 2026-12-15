import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));

// A long-running turn allows the caller to exit and another client to take control.
const fake = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.env.GIT_INDEX_FILE) process.exit(2);
const threadId = 'thread-' + process.env.ANYSWARM_MEMBER;
const emit = value => console.log(JSON.stringify(value));
const event = (method, data) => emit({method,params:{threadId,...data}});
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line);
  const answer = result => emit({id,result});
  if (method === 'initialize') answer({});
  if (method === 'thread/start') answer({thread:{id:threadId},sandbox:{type:'workspaceWrite'}});
  if (method === 'turn/start' || method === 'turn/steer') {
    if (params.input[0].text.includes('refuse-one') && threadId === 'thread-a2')
      return emit({id,error:{message:'private provider text'}});
    fs.appendFileSync(process.env.HOME + '/' + threadId, JSON.stringify(params.input[0].text) + '\\n');
    if (method === 'turn/start') answer({turn:{id:'t'}});
    else answer({turnId:'t'});
    event('thread/tokenUsage/updated',{tokenUsage:{total:{totalTokens:50}}});
  }
  if (method === 'turn/interrupt') {
    answer({});
    event('turn/completed',{turn:{id:'t',status:'interrupted'}});
  }
});
`;

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'native-run-')));
  const cwd = join(home, 'repo');
  const env = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'), PATH: home + ':' + process.env.PATH };
  await mkdir(cwd);
  await writeFile(join(home, 'codex'), fake, { mode: 0o700 });
  async function command(...args: string[]) {
    const { stdout } = await exec(process.execPath, [cli, 'swarm', ...args], { cwd, env, timeout: 15_000 });
    return JSON.parse(stdout);
  }
  async function until(run: string, ready: (state: any) => boolean) {
    for (let i = 0; i < 50; i++) {
      const state = await command('list', run);
      if (ready(state)) return state;
      await delay(50);
    }
    assert.fail('Expected transition did not occur');
  }
  t.after(async () => {
    const { runs } = await command('list');
    for (const { run, status } of runs) if (status !== 'closed') await command('close', run);
    await rm(home, { recursive: true, force: true });
  });
  return { home, cwd, env, command, until };
}

test('MCP disconnect, new CLI, dirty project, dynamic worktree, changing goals and partial delivery', { timeout: 45_000 }, async t => {
  const { home, cwd, env, command, until } = await fixture(t);
  const git = (...args: string[]) => exec('git', args, { cwd, env });
  await git('init', '-q');
  await writeFile(join(cwd, 'source'), 'base');
  await git('add', 'source');
  await git('-c', 'user.name=Example', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base');
  await writeFile(join(cwd, 'source'), 'local');
  const client = new Client({ name: 'swarm-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'swarm', 'mcp'], cwd, env: { ...env, GIT_INDEX_FILE: join(home, 'other-index') } }));
  const reply = await client.callTool({ name: 'swarm_start', arguments: { goal: 'Fix parser', maxAgents: 3 } });
  await client.close();
  assert.ok(!reply.isError, JSON.stringify(reply.content));
  const { run, directory } = reply.structuredContent as any;
  assert.equal((await command('list')).runs[0].run, run);
  const running = await until(run, state => state.tokens >= 100);
  assert.deepEqual(running.members.map((m: any) => m.session), ['thread-a1', 'thread-a2']);
  assert.match(await readFile(join(home, 'thread-a1'), 'utf8'), /a1, a2/);
  const send = await command('send', run, 'refuse-one');
  assert.deepEqual(send.delivery.map((d: any) => d.status), ['accepted', 'unknown']);
  assert.equal(send.revision, 1);
  assert.match(await readFile(join(directory, 'coordination/GOAL.md'), 'utf8'), /refuse-one/);
  const add = ['spawn', run, '--workspace', 'worktree', '--request-id', 'try-one'];
  assert.deepEqual((await command(...add)).added, ['a3']);
  assert.deepEqual((await command(...add)).added, ['a3']);
  await assert.rejects(command(...add, 'different'), /Conflicting requestId/);
  await assert.rejects(command('spawn', run), /maxAgents/);
  await until(run, state => state.members[2].acceptedRevision === 1);
  const { member, changedPaths } = await command('inspect', run, '--member', 'a3');
  assert.notEqual(member.cwd, cwd);
  assert.deepEqual(changedPaths, ['source']);
  assert.equal(await readFile(join(member.cwd, 'source'), 'utf8'), 'local');
  await writeFile(join(member.cwd, 'source'), 'candidate');
  await command('interrupt', run, '--member', 'a1');
  assert.equal((await command('list', run)).members[0].status, 'idle');
  await command('stop', run, '--member', 'a1');
  assert.deepEqual((await command('spawn', run, 'audit')).added, ['a4']);
  assert.equal((await command('close', run)).status, 'closed');
  assert.equal((await command('close', run)).status, 'closed');
  assert.equal(await readFile(join(member.cwd, 'source'), 'utf8'), 'candidate');
  assert.equal(await readFile(join(cwd, 'source'), 'utf8'), 'local');
  await assert.rejects(command('send', run, 'later'), /closed/);
});

test('deadlines, token threshold, missing binary and input limits are observable', { timeout: 30_000 }, async t => {
  const { cwd, env, command, until } = await fixture(t);
  const created = await exec(process.execPath, [cli, 'create', '--time', '100ms', 'empty'], { cwd, env });
  const empty = JSON.parse(created.stdout);
  assert.equal((await until(empty.run, s => s.status === 'closed')).reason, 'deadline');
  const { run } = await command('start', '--agents', '1', '--max-tokens', '40', 'bounded');
  assert.equal((await until(run, s => s.status === 'closed')).reason, 'tokens');
  for (const args of [['start', '--agents', '0', 'no'], ['list', '../state'], ['stop', run], ['send', run],
    ['start', '--backend', 'orca', '--max-tokens', '1', 'no'], ['create', '--backend', 'sandbox', '--workspace', 'shared', 'no']])
    await assert.rejects(command(...args), /Invalid|cannot enforce|private snapshots/);
  const { stdout } = await exec(process.execPath, [cli, 'swarm', 'start', '--agents', '1', 'missing'],
    { cwd, env: { ...env, PATH: '/nonexistent' } });
  const failed = await until(JSON.parse(stdout).run, s => s.members[0].status === 'failed');
  assert.match(failed.members[0].error, /codex/i);
  assert.equal((await command('close', failed.run)).status, 'closed');
});

test('local control is project scoped and a stale endpoint is never treated as active', { timeout: 30_000 }, async t => {
  const { cwd, home, env, command } = await fixture(t);
  const { run, directory } = await command('create', '--time', '20s', 'private goal');
  const endpoint = join(directory, 'endpoint.json');
  const other = join(home, 'different');
  await mkdir(other);
  await assert.rejects(exec(process.execPath, [cli, 'close', run], { cwd: other, env }), /Unknown run/);
  const saved = await readFile(endpoint, 'utf8');
  assert.ok(!JSON.stringify(await command('list', run)).includes(JSON.parse(saved).secret));
  try {
    await rm(endpoint);
    assert.equal((await command('list', run)).status, 'unreachable');
    await assert.rejects(command('spawn', run), /unreachable/);
  } finally {
    await writeFile(endpoint, saved, { mode: 0o600 });
  }
  assert.equal((await command('close', run)).status, 'closed');
});
