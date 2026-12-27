import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localWorktree } from '../../../src/environments/index.js';

const actor = { kind: 'agent', id: 'worker', run: 'run', generation: 1 } as const;
const request = { requestId: 'allocate' };
const signal = () => new AbortController().signal;

test('local worktree preserves caller state and resumes its private files and home', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-local-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'tracked'), 'base');
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(join(repo, 'tracked'), 'staged');
  git('add', 'tracked');
  writeFileSync(join(repo, 'tracked'), 'unstaged');
  writeFileSync(join(repo, 'private'), 'untracked');
  const before = [git('rev-parse', 'HEAD'), git('status', '--porcelain'), git('diff'), git('diff', '--cached')];
  const env = localWorktree({ root: join(root, 'leases'), repository: repo });
  const lease = await env.provider.allocate(actor, request, signal());
  assert.deepEqual(await env.provider.allocate(actor, request, signal()), lease);
  const command = { command: process.execPath, args: ['-e', `
    const fs=require('node:fs'), rl=require('node:readline').createInterface({input:process.stdin});
    rl.on('close',()=>process.stdin.destroy()); let first=true;
    rl.on('line', line=>{
      if(first){first=false; if(line==='first'){fs.writeFileSync('result.txt','one');fs.writeFileSync(process.env.HOME+'/memory','saved');console.log('ask');}
      else {if(fs.readFileSync(process.env.HOME+'/memory','utf8')!=='saved')process.exit(2);console.log(fs.readFileSync('result.txt','utf8'));rl.close();}}
      else {fs.appendFileSync('result.txt',line);rl.close();}
    });
  `] };
  assert.equal(await env.execute(lease, command, { signal: signal(), input: 'first', async onLine(line) { assert.equal(line, 'ask'); return '+two'; } }), 'settled');
  const output: string[] = [];
  assert.equal(await env.execute(lease, command, { signal: signal(), input: 'again', async onLine(line) { output.push(line); } }), 'settled');
  assert.deepEqual(output, ['one+two']);
  assert.equal(await env.stop(lease), 'stopped');
  assert.equal(new TextDecoder().decode(await env.readFile(lease, 'result.txt', 1024)), 'one+two');
  await assert.rejects(env.readFile(lease, '../private', 1024));
  assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
  assert.deepEqual(await env.provider.find(actor, request), []);
  assert.deepEqual([git('rev-parse', 'HEAD'), git('status', '--porcelain'), git('diff'), git('diff', '--cached')], before);
  assert.equal(readFileSync(join(repo, 'private'), 'utf8'), 'untracked');
  assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length - 1, 1);
  assert.equal(readdirSync(join(root, 'leases'), { withFileTypes: true }).filter(x => x.isDirectory()).length, 0);
});

test('local cancellation proves detached descendants stopped before file export and release', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-cancel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = localWorktree({ root: join(root, 'leases') });
  const lease = await env.provider.allocate(actor, request, signal());
  const cancel = new AbortController();
  let childPid = 0;
  const done = Promise.withResolvers<void>();
  const result = env.execute(lease, { command: process.execPath, args: ['-e', `
    const fs=require('node:fs'),{spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
    fs.writeFileSync('partial','preserved'); console.log(child.pid); setInterval(()=>{},1000);
  `] }, { signal: cancel.signal, input: 'start', async onLine(line) { childPid = Number(line); done.resolve(); } });
  await done.promise;
  await assert.rejects(env.readFile(lease, 'partial', 100));
  cancel.abort();
  assert.equal(await result, 'failed');
  assert.equal(await env.stop(lease), 'stopped');
  assert.throws(() => process.kill(childPid, 0));
  assert.equal(new TextDecoder().decode(await env.readFile(lease, 'partial', 100)), 'preserved');
  assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
});

test('file export rejects symbolic links and oversized output', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-export-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = localWorktree({ root: join(root, 'leases') });
  const lease = await env.provider.allocate(actor, request, signal());
  assert.equal(await env.execute(lease, { command: process.execPath, args: ['-e', `
    const fs=require('node:fs');fs.writeFileSync('normal','abcd');fs.symlinkSync('normal','link');
  `] }, { signal: signal(), input: '', async onLine() {} }), 'settled');
  await assert.rejects(env.readFile(lease, 'normal', 3));
  await assert.rejects(env.readFile(lease, 'link', 10));
  assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
});

test('a fresh local adapter can reconcile a stopped worktree without leaving Git metadata', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-reopen-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'seed']);
  const options = { root: join(root, 'leases'), repository: repo };
  const original = localWorktree(options);
  const lease = await original.provider.allocate(actor, request, signal());
  assert.equal(await original.execute(lease, { command: process.execPath, args: ['-e', "require('node:fs').writeFileSync('result','checkpoint')"] }, { signal: signal(), input: '', async onLine() {} }), 'settled');
  const replacement = localWorktree(options);
  assert.deepEqual(await replacement.provider.find(actor, request), [lease]);
  assert.equal(await replacement.stop(lease), 'stopped');
  assert.equal(new TextDecoder().decode(await replacement.readFile(lease, 'result', 100)), 'checkpoint');
  assert.equal(await replacement.provider.release(lease, { requestId: 'cleanup' }), 'released');
  const listed = execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  assert.equal(listed.split('worktree ').length - 1, 1);
});

test('failed revision preparation remains discoverable and can release its unused lease', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-prepare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); execFileSync('git', ['init', '-q', repo]);
  const env = localWorktree({ root: join(root, 'leases'), repository: repo, revision: 'missing' });
  await assert.rejects(env.provider.allocate(actor, request, signal()));
  const found = await env.provider.find(actor, request);
  assert.ok(found !== 'unknown');
  assert.equal(found.length, 1);
  assert.equal(await env.provider.release(found[0], { requestId: 'cleanup' }), 'released');
  assert.deepEqual(await env.provider.find(actor, request), []);
});

test('stopped file collection rejects a FIFO before it can block a reader', async t => {
  const { boundedFile } = await import('../../../src/environments/common.js');
  const path = mkdtempSync(join(tmpdir(), 'file-kind-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  execFileSync('mkfifo', [join(path, 'result')]);
  await assert.rejects(boundedFile(path, 'result', 200), { code: 'DENIED' });
});

test('a missing supervisor before process start does not strand an active worktree writer', async t => {
  // Simulate a deployment disappearing between allocation and another turn.
  // Only this isolated copy loses a file. Concurrent consumers use their own installation.
  const { cp, rm } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const root = mkdtempSync(join(tmpdir(), 'missing-supervisor-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  await cp(new URL('../../../src/', import.meta.url), join(root,'src'), {recursive:true});
  writeFileSync(join(root,'package.json'), '{"type":"module"}');
  const deployed = await import(pathToFileURL(join(root,'src/environments/local.js')).href) as { localWorktree: typeof localWorktree };
  const environment = deployed.localWorktree({ root:join(root,'private'), stopMs:100 });
  const lease = await environment.provider.allocate(actor, request, signal());
  await rm(join(root,'src/process/supervisor.py'));
  const state = await environment.execute(lease, {command:'/bin/true'}, {
    input:'', signal:signal(), async onLine() { return undefined; },
  });
  assert.equal(state,'failed');
  assert.equal(await environment.stop(lease),'stopped');
  assert.equal(await environment.provider.release(lease,{requestId:'cleanup'}),'released');
  assert.deepEqual(await environment.provider.find(actor,request),[]);
});
