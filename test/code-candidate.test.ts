import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareCodeCandidate, selectEditorFiles } from '../examples/code/candidate.js';
import { verifyCodeCandidate } from '../examples/code/verification.js';

const text = (data: string) => ({ encoding: 'utf8' as const, data });

test('the Code host integrates a Worker edit with the current user files and identifies the write set', () => {
  const baseline = { 'src.txt': text('already dirty\n'), 'new.txt': text('untracked\n') };
  const current = { ...baseline, 'new.txt': text('changed by user during the turn\n') };
  const candidate = prepareCodeCandidate(baseline, current, [{
    ...baseline, 'src.txt': text('already dirty\nupdated by Code\n'),
  }]);

  assert.equal(candidate.status, 'ready');
  assert.deepEqual(candidate.changes.map(change => change.path), ['src.txt']);
  assert.equal(Buffer.from(candidate.files['new.txt'].data, 'base64').toString(), 'changed by user during the turn\n');
  assert.equal(Buffer.from(candidate.files['src.txt'].data, 'base64').toString(), 'already dirty\nupdated by Code\n');
});

test('Code excludes ignored Worker additions and applies the host candidate budget after merging', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-code-candidate-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  await writeFile(join(cwd, '.gitignore'), 'dist/\n');
  const baseline = { '.gitignore': text('dist/\n'), 'tracked.mjs': text('42') };
  const worker = { ...baseline, 'dist/out.js': text('bundle'), 'node_modules/test.js': text('dependency'), 'src.mjs': text('44') };
  const selected = await selectEditorFiles(cwd, baseline, worker, true, t.signal);
  assert.deepEqual(Object.keys(selected), ['.gitignore', 'tracked.mjs', 'src.mjs']);
  assert.throws(() => prepareCodeCandidate(baseline, baseline, [selected, { ...baseline, 'second.mjs': text('45') }], undefined,
    { maxFiles: 3, maxBytes: 1024, maxFileBytes: 512, maxEntries: 50, timeoutMs: 1_000 }), /file count limit/);
});

test('an exit-zero checker that modifies candidate source cannot authorize writeback', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'anyswarm-code-check-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const baseline = { 'src.txt': text('original') };
  const candidate = prepareCodeCandidate(baseline, baseline, [{ 'src.txt': text('proposed') }]);
  assert.equal(candidate.status, 'ready');
  const evidence = await verifyCodeCandidate(cwd, candidate, [process.execPath, '-e',
    "require('node:fs').writeFileSync('src.txt', 'changed during check')"], 1000, t.signal);
  assert.equal(evidence.exitCode, 0);
  assert.equal(evidence.status, 'candidate-modified');
});
