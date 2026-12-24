import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyCodeChanges } from '../use-cases/code/worktree.js';

const text = (data: string) => ({ encoding: 'utf8' as const, data });

test('Code writeback refuses a stale candidate before changing any project file', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-code-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'a.txt'), 'original A\n');
  await writeFile(join(cwd, 'b.txt'), 'user saved B during verification\n');
  const changes = [
    { path: 'a.txt', before: text('original A\n'), after: text('edited A\n') },
    { path: 'b.txt', before: text('original B\n'), after: text('edited B\n') },
  ];

  assert.deepEqual(await applyCodeChanges(cwd, cwd, changes), { status: 'conflict', paths: ['b.txt'] });
  assert.equal(await readFile(join(cwd, 'a.txt'), 'utf8'), 'original A\n');
  assert.equal(await readFile(join(cwd, 'b.txt'), 'utf8'), 'user saved B during verification\n');
});

test('Code retains writes through a previously opened host file after applying a replacement', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-code-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const output = join(cwd, 'reports');
  const target = join(cwd, 'user.txt');
  await mkdir(output);
  await writeFile(target, 'original\n');
  const handle = await open(target, 'r+');
  try {
    const result = await applyCodeChanges(cwd, output, [{ path: 'user.txt', before: text('original\n'), after: text('agent edit\n') }]);
    assert.equal(result.status, 'applied');
    assert.ok(result.recoveryDirectory?.startsWith(output + '/'));
    await handle.write('user edit\n', 0, 'utf8');
    assert.equal(await readFile(target, 'utf8'), 'agent edit\n');
    assert.equal(await readFile(join(result.recoveryDirectory, 'original-0'), 'utf8'), 'user edit\n');
  } finally { await handle.close(); }
});
