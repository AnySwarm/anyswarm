import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { describeWorkspace, prepareWorkspace } from '../src/native/workspace.js';

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

async function example(t: TestContext) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'anyswarm-worktree-')));
  t.after(() => rm(parent, { force: true, recursive: true }));
  const root = join(parent, 'example');
  const target = join(parent, 'candidate');
  await mkdir(root);
  git(root, 'init', '--quiet');
  await mkdir(join(root, 'module'));
  await writeFile(join(root, 'module/worker'), 'original');
  await writeFile(join(root, 'removed'), 'obsolete');
  await writeFile(join(root, '.gitignore'), '.secret\n');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  return { root, target, parent };
}

test('the detached candidate includes current working bytes and preserves the original index and branch', async t => {
  const { root, target } = await example(t);
  const worker = join(root, 'module/worker');
  await writeFile(worker, 'staged');
  git(root, 'add', 'module/worker');
  await writeFile(worker, 'latest');
  await chmod(worker, 0o755);
  await unlink(join(root, 'removed'));
  await writeFile(join(root, 'new\nfile'), Buffer.from([0, 255]));
  await writeFile(join(root, '.secret'), 'private');
  const originalIndex = await readFile(join(root, '.git/index'));
  const branch = git(root, 'symbolic-ref', 'HEAD');
  const revision = git(root, 'rev-parse', 'HEAD');
  const cwd = await prepareWorkspace(join(root, 'module'), target);
  assert.equal(cwd, join(target, 'module'));
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), revision);
  assert.equal(git(cwd, 'branch', '--show-current'), '');
  assert.equal(await readFile(join(cwd, 'worker'), 'utf8'), 'latest');
  assert.ok((await stat(join(cwd, 'worker'))).mode & 0o100);
  assert.deepEqual(await readFile(join(target, 'new\nfile')), Buffer.from([0, 255]));
  assert.ok(!existsSync(join(target, 'removed')));
  assert.ok(!existsSync(join(target, '.secret')));
  assert.deepEqual((await describeWorkspace(cwd)).sort(), ['module/worker', 'new\nfile', 'removed']);
  await writeFile(join(cwd, 'worker'), 'candidate only');
  assert.equal(await readFile(worker, 'utf8'), 'latest');
  assert.equal(git(root, 'symbolic-ref', 'HEAD'), branch);
  assert.equal(git(root, 'rev-parse', 'HEAD'), revision);
  assert.deepEqual(await readFile(join(root, '.git/index')), originalIndex);
});

test('snapshot and observation do not run Git checkout hooks or clean/smudge filters', async t => {
  const { root, target, parent } = await example(t);
  const marker = join(parent, 'ran');
  const hook = join(root, '.git/hooks/post-checkout');
  await writeFile(hook, '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o755 });
  await writeFile(join(root, '.gitattributes'), '* filter=probe\n');
  for (const operation of ['smudge', 'clean']) git(root, 'config', 'filter.probe.' + operation, 'touch "' + marker + '" && cat');
  git(root, 'config', 'filter.probe.required', 'true');
  await writeFile(join(root, 'module/worker'), 'changed!');
  await prepareWorkspace(root, target);
  assert.ok((await describeWorkspace(target)).includes('module/worker'));
  assert.ok(!existsSync(marker));
});

test('rejects symlink escapes, protects existing directories, and unregisters incomplete worktrees', async t => {
  const { root, target, parent } = await example(t);
  const secret = join(parent, 'secret');
  await writeFile(secret, 'do not copy');
  await symlink(secret, join(root, 'external'));
  const before = git(root, 'worktree', 'list', '--porcelain');
  await assert.rejects(prepareWorkspace(root, target));
  assert.equal(git(root, 'worktree', 'list', '--porcelain'), before);
  assert.ok(!existsSync(target));
  await unlink(join(root, 'external'));
  await mkdir(target);
  await writeFile(join(target, 'file'), 'mine');
  await assert.rejects(prepareWorkspace(root, target));
  assert.equal(await readFile(join(target, 'file'), 'utf8'), 'mine');
  await assert.rejects(prepareWorkspace(root, join(root, 'inside')));
  assert.ok(!existsSync(join(root, 'inside')));
  await assert.rejects(prepareWorkspace(parent, join(parent, 'nongit')));
  assert.deepEqual(await describeWorkspace(parent), []);
});

test('bounded inspection includes staged changes, handles renames and ignores untracked secrets', async t => {
  const { root } = await example(t);
  git(root, 'mv', 'removed', 'renamed');
  await writeFile(join(root, '.secret'), 'private');
  assert.deepEqual((await describeWorkspace(root)).sort(), ['removed', 'renamed']);
  for (let i = 0; i < 110; i++) await writeFile(join(root, 'new' + i), 'eligible');
  assert.equal((await describeWorkspace(root)).length, 100);
});

test('a tracked parent replaced by an ignored symlink cannot redirect snapshot reads', async t => {
  const { root, target, parent } = await example(t);
  await writeFile(join(parent, 'worker'), 'outside');
  await rm(join(root, 'module'), { recursive: true });
  await symlink(parent, join(root, 'module'));
  await writeFile(join(root, '.gitignore'), 'module\n');
  await assert.rejects(prepareWorkspace(root, target));
  assert.ok(!existsSync(target));
});

test('an uninitialized submodule remains uninitialized and a sparse checkout fails closed', async t => {
  const { root, target, parent } = await example(t);
  git(root, 'update-index', '--add', '--cacheinfo', '160000,' + git(root, 'rev-parse', 'HEAD') + ',library');
  await mkdir(join(root, 'library'));
  await prepareWorkspace(root, target);
  assert.ok(!existsSync(join(target, 'library')));
  git(root, 'update-index', '--skip-worktree', 'module/worker');
  const incomplete = join(parent, 'incomplete');
  await assert.rejects(prepareWorkspace(root, incomplete), /complete checkout/);
  assert.ok(!existsSync(incomplete));
});
