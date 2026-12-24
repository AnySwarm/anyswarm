import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareCodeCandidate, selectEditorFiles } from '../use-cases/code/candidate.js';
import { verifyCodeCandidate } from '../use-cases/code/verification.js';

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

test('npm test verifies an isolated candidate using installed Ajv in ordinary ESM and CommonJS projects', { timeout: 40_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-code-dependencies-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = join(root, 'host');
  const reports = join(root, 'reports');
  await mkdir(host);
  await mkdir(reports);
  const manifest = JSON.stringify({ private: true, scripts: { test: 'node check.cjs && node check.mjs' }, dependencies: { ajv: '8.20.0' } });
  await writeFile(join(host, 'package.json'), manifest);
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: host, timeout: 30_000, stdio: 'pipe' });
  const files = {
    'package.json': text(manifest),
    'check.mjs': text("import Ajv from 'ajv'; import assert from 'node:assert/strict'; import {readFileSync,writeFileSync} from 'node:fs'; assert.equal(new Ajv().validate({type:'number'}, 42),true); assert.equal(readFileSync('src.txt','utf8'),'candidate'); writeFileSync(import.meta.resolve('ajv').replace('file://',''), '// isolated copy modified');"),
    'check.cjs': text("const assert=require('node:assert/strict'); const Ajv=require('ajv'); assert.equal(new Ajv().validate({type:'number'},42),true);"),
    'src.txt': text('candidate'),
  };
  // Both Node resolvers use Ajv. The last check also modifies its private install.
  for (const [path, entry] of Object.entries(files)) await writeFile(join(host, path), entry.data);
  const dependency = join(host, 'node_modules/ajv/dist/ajv.js');
  const original = await readFile(dependency, 'utf8');
  execFileSync('npm', ['test'], { cwd: host, timeout: 10_000, stdio: 'pipe' });
  await writeFile(dependency, original);
  await writeFile(join(host, 'src.txt'), 'host content');
  const candidate = prepareCodeCandidate({}, {}, [files]);
  assert.equal(candidate.status, 'ready');
  const result = await verifyCodeCandidate(reports, candidate, ['npm', 'test'], 15_000, t.signal, undefined, host);
  assert.equal(result.status, 'passed', result.output);
  assert.equal(await readFile(dependency, 'utf8'), original);
  assert.equal(await readFile(join(host, 'src.txt'), 'utf8'), 'host content');

  const absent = prepareCodeCandidate({}, {}, [{ ...files, 'package.json': text(JSON.stringify({ private: true,
    scripts: { test: 'node check.mjs' }, dependencies: { 'anyswarm-missing-dependency-fixture': '1.0.0' } })) }]);
  assert.equal(absent.status, 'ready');
  const missing = await verifyCodeCandidate(reports, absent, ['npm', 'test'], 15_000, t.signal, undefined, host);
  assert.equal(missing.status, 'dependency-environment-unavailable');
  assert.match(missing.output, /DEPENDENCIES_MISSING_OR_INVALID/);
  assert.equal(missing.exitCode, null);

  await writeFile(join(host, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/*'] }));
  const workspace = join(host, 'packages/app');
  await mkdir(workspace, { recursive: true });
  const workspaceResult = await verifyCodeCandidate(reports, candidate, ['npm', 'test'], 15_000, t.signal, undefined, workspace);
  assert.equal(workspaceResult.status, 'passed', workspaceResult.output);
  assert.equal(await readFile(dependency, 'utf8'), original);
});


test('Code reports unsupported dependency links and oversized installs before invoking the check', async t => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-code-dependency-bounds-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = join(root, 'host');
  const reports = join(root, 'reports');
  await mkdir(join(host, 'node_modules'), { recursive: true });
  await mkdir(reports);
  const outside = join(root, 'outside.js');
  await writeFile(outside, 'original');
  await symlink(outside, join(host, 'node_modules/linked'));
  const candidate = prepareCodeCandidate({}, {}, [{ 'package.json': text('{}'), 'src.txt': text('candidate') }]);
  assert.equal(candidate.status, 'ready');
  const command = [process.execPath, '-e', 'throw new Error("must not execute")'];
  const linked = await verifyCodeCandidate(reports, candidate, command, 1000, t.signal, undefined, host);
  assert.equal(linked.status, 'dependency-environment-unavailable');
  assert.match(linked.output, /DEPENDENCIES_UNSUPPORTED/);
  assert.equal(linked.exitCode, null);
  assert.equal(await readFile(outside, 'utf8'), 'original');
  await rm(join(host, 'node_modules/linked'));
  const large = join(host, 'node_modules/large.bin');
  await writeFile(large, '');
  await truncate(large, 256 * 1024 ** 2 + 1);
  const oversized = await verifyCodeCandidate(reports, candidate, command, 1000, t.signal, undefined, host);
  assert.equal(oversized.status, 'dependency-environment-unavailable');
  assert.match(oversized.output, /DEPENDENCIES_TOO_LARGE/);
  assert.equal(oversized.exitCode, null);

  const ordinary = prepareCodeCandidate({}, {}, [{ 'src.txt': text('candidate') }]);
  assert.equal(ordinary.status, 'ready');
  const independent = await verifyCodeCandidate(reports, ordinary, [process.execPath, '-e', 'process.exit(0)'],
    1000, t.signal, undefined, host);
  assert.equal(independent.status, 'passed');
});
