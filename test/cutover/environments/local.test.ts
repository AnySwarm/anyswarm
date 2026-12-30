import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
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

test('a preparing Git worktree cannot be declared stopped or released', async t => {
  for (const outcome of ['completed', 'cancelled', 'rejected'] as const) await t.test(outcome, async t => {
    const root = mkdtempSync(join(tmpdir(), 'environment-preparing-'));
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'result'), 'seed');
    git('add', 'result');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'seed');
    const entered = join(root, 'checkout-entered'), resume = join(root, 'checkout-resume');
    // Delay a real Git checkout at its external hook boundary, with a hard bound
    // even if the assertion fails. No provider internals or host settings change.
    writeFileSync(join(repo, '.git/hooks/post-checkout'), `#!/bin/sh
  touch '${entered}'
  i=0
  while test ! -e '${resume}'; do
    i=$((i+1)); test "$i" -lt 500 || exit 1
    sleep 0.01
  done
  exit ${outcome === 'rejected' ? 1 : 0}
  `, { mode: 0o700 });
    const env = localWorktree({ root: join(root, 'leases'), repository: repo });
    const controller = new AbortController();
    const allocation = env.provider.allocate(actor, request, controller.signal).then(
      lease => ({ lease, error: undefined }), error => ({ lease: undefined, error }),
    );
    t.after(async () => {
      writeFileSync(resume, '');
      await allocation;
      const found = await env.provider.find(actor, request);
      if (found !== 'unknown') for (const lease of found) await env.provider.release(lease, { requestId: 'cleanup' });
      rmSync(root, { recursive: true, force: true });
    });
    const deadline = Date.now() + 3000;
    while (!existsSync(entered) && Date.now() < deadline) await pause(10);
    assert.ok(existsSync(entered), 'Git checkout reached its bounded hook');
    const found = await env.provider.find(actor, request);
    assert.ok(found !== 'unknown' && found.length === 1);
    const lease = found[0];
    if (outcome === 'cancelled') controller.abort();
    assert.equal(await env.stop(lease), 'unknown');
    assert.equal(await env.provider.stopWriters!(actor, lease), 'unknown');
    await assert.rejects(env.readFile(lease, 'result', 100), { code: 'CONFLICT' });
    assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'unknown');
    assert.deepEqual(await env.provider.find(actor, request), [lease]);
    writeFileSync(resume, '');
    const result = await allocation;
    assert.equal(result.lease, undefined, 'a fenced allocation cannot later hand out its lease');
    if (outcome === 'completed') assert.equal(result.error?.code, 'CONFLICT');
    else if (outcome === 'cancelled') assert.equal(result.error?.name, 'AbortError');
    else assert.ok(result.error, 'failed Git checkout rejects allocation');
    assert.equal(await env.stop(lease), 'stopped');
    assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
    assert.deepEqual(await env.provider.find(actor, request), []);
    assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length - 1, 1);
  });
});

test('a detached Git checkout helper cannot outlive preparation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'environment-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '--allow-empty', '-qm', 'seed']);
  writeFileSync(join(repo, '.git/hooks/post-checkout'), `#!${process.execPath}
    const child = require('node:child_process').spawn(process.execPath,
      ['-e', 'setTimeout(() => {}, 3500)'], { detached: true, stdio: 'ignore' });
    require('node:fs').writeFileSync('helper-pid', String(child.pid));
    child.unref();
  `, { mode: 0o700 });
  const env = localWorktree({ root: join(root, 'leases'), repository: repo });
  const lease = await env.provider.allocate(actor, request, AbortSignal.timeout(10000));
  const pid = Number(new TextDecoder().decode(await env.readFile(lease, 'helper-pid', 100)));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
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

test('private projects and homes are distinct and release reclaims only the selected lease', async t => {
  const root = mkdtempSync(join(tmpdir(), 'private-leases-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = localWorktree({ root });
  const leases = await Promise.all(['a','b'].map(id => env.provider.allocate({ ...actor, id }, request, signal())));
  for (const lease of leases) {
    const path = join(root, lease.resourceKey);
    assert.ok(existsSync(join(path, 'project')) && existsSync(join(path, 'home')));
    await env.provider.release(lease, request);
    assert.equal(existsSync(path), false);
  }
});
