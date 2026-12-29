import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  renameSync,
  linkSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { prepareWorkspace } from '@anyswarm/core/sessions';

test('managed preparation is staged, explicit and never reseeds on reopen', async t => {
  const base = mkdtempSync(join(tmpdir(), 'seed-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const directory = join(base, 'input'),
    root = join(base, 'store');
  mkdirSync(directory);
  writeFileSync(join(directory, 'run'), 'dirty', { mode: 0o755 });
  writeFileSync(join(directory, '.env'), 'excluded');
  const seed = { directory, files: ['run'] };
  const project = await prepareWorkspace({ kind: 'managed', root, seed });
  assert.deepEqual(readdirSync(project.directory), ['run']);
  const path = join(project.directory, 'run');
  assert.equal(readFileSync(path, 'utf8'), 'dirty');
  assert.ok(statSync(path).mode & 0o100);
  writeFileSync(path, 'edited');
  const reopen = { kind: 'managed', root, id: project.id } as const;
  assert.equal(readFileSync(join((await prepareWorkspace(reopen)).directory, 'run'), 'utf8'), 'edited');
  await assert.rejects(prepareWorkspace({ ...reopen, seed }));
  await assert.rejects(prepareWorkspace({ ...reopen, id: 'missing' }));
  symlinkSync('run', join(directory, 'sym'));
  execFileSync('mkfifo', [join(directory, 'fifo')]);
  for (const files of [
    ['run', 'run'],
    ['../run'],
    ['sym'],
    ['fifo'],
    ['.env'],
    ['.git/config'],
    Array(10001).fill('x'),
  ])
    await assert.rejects(prepareWorkspace({ kind: 'managed', root, seed: { directory, files } }));
  linkSync(join(directory, 'run'), join(directory, 'other'));
  await assert.rejects(prepareWorkspace({ kind: 'managed', root, seed }));
  await assert.rejects(prepareWorkspace({ kind: 'managed', root: directory, seed }));
  assert.deepEqual(readdirSync(root), [project.id]);
  renameSync(project.directory, project.directory + '-old');
  mkdirSync(project.directory);
  await assert.rejects(prepareWorkspace(reopen));
});

test('borrowed cwd survives loss of the adapter and replacement of the user path', async t => {
  const { localWorktree } = await import('@anyswarm/core/sessions');
  const base = mkdtempSync(join(tmpdir(), 'borrowed-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const directory = join(base, 'repo'),
    root = join(base, 'private');
  mkdirSync(directory);
  const sibling = join(base, 'sibling');
  mkdirSync(sibling);
  const sentinels = [base, directory, sibling].map(d => join(d, 'keep'));
  for (const path of sentinels) writeFileSync(path, 'dirty');
  const state = () =>
    [...sentinels, base, directory, sibling].map(path => {
      const { mode, uid, gid, ino } = statSync(path);
      return [mode, uid, gid, ino, sentinels.includes(path) ? readFileSync(path, 'utf8') : null];
    });
  const before = state();
  const project = await prepareWorkspace({ kind: 'borrowed', directory });
  const actor = { kind: 'agent', run: 'run', id: 'member', generation: 1 } as const;
  const request = { requestId: 'allocate' };
  const options = { root, repository: directory };
  const env = localWorktree(options);
  const lease = await env.provider.allocateInWorkspace!(actor, request, AbortSignal.timeout(3000), project);
  const alias = await prepareWorkspace({ kind: 'borrowed', directory });
  assert.deepEqual(
    await env.provider.allocateInWorkspace!(actor, request, AbortSignal.timeout(3000), alias),
    lease,
  );
  const io = {
    signal: AbortSignal.timeout(5000),
    input: '',
    async onLine() {
      return undefined;
    },
  };
  const command = { command: process.execPath, args: ['-e', "require('fs').writeFileSync('new','value')"] };
  assert.equal(await env.execute(lease, command, io), 'settled');
  assert.equal(readFileSync(join(directory, 'new'), 'utf8'), 'value');
  renameSync(directory, directory + '-old');
  mkdirSync(directory);
  await assert.rejects(env.execute(lease, command, io));
  const second = localWorktree(options);
  assert.deepEqual(await second.provider.find(actor, request), [lease]);
  await assert.rejects(second.readFile(lease, 'keep', 100));
  for (let i = 0; i < 2; i++) assert.equal(await second.stop(lease), 'stopped');
  assert.equal(await second.provider.release(lease, request), 'released');
  assert.deepEqual(readdirSync(directory), []);
  rmSync(directory, { recursive: true });
  renameSync(directory + '-old', directory);
  assert.deepEqual(state(), before);
});

test('changing input invalidates the complete staged import', async t => {
  const base = mkdtempSync(join(tmpdir(), 'unstable-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'store'),
    directory = join(base, 'input');
  mkdirSync(directory);
  const path = join(directory, 'file');
  writeFileSync(path, 'v1');
  await assert.rejects(
    prepareWorkspace({
      kind: 'managed',
      root,
      seed: { directory, files: ['file'] },
      meter(event) {
        if (event === 'seedBytes') writeFileSync(path, 'v2');
      },
    }),
  );
  assert.deepEqual(readdirSync(root), []);
});
