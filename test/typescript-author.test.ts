import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const execute = promisify(execFile);
const runner = resolve(import.meta.dirname, '../scripts/anyswarm-source-runner.js');

test('run accepts a multi-file TS author entry and public SDK imports in an ordinary CommonJS project', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-author-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  await writeFile(join(directory, 'value.ts'), 'export enum Result { Answer = 42 }\n');
  await writeFile(join(directory, 'harness.ts'), `import { Result } from './value.js';
import { createHarnessSession } from '@anyswarm/core';
const value: number = Result.Answer;
console.log(JSON.stringify({value, sdk: typeof createHarnessSession, args: process.argv.slice(2)}));
`);
  const result = await execute(process.execPath, ['--enable-source-maps', runner, join(directory, 'harness.ts'), '用户输入'], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout), { value: 42, sdk: 'function', args: ['用户输入'] });
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')), { type: 'commonjs' });
});

test('run executes a default Harness with its TypeScript configuration and reports original error positions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-harness-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'config-values.ts'), 'export const answer: number = 42;\n');
  await writeFile(join(directory, 'config.ts'), "import { answer } from './config-values.js';\nexport default { answer };\n");
  await writeFile(join(directory, 'harness.ts'), `import type { Harness } from '@anyswarm/core';
const harness: Harness = { apiVersion: 1, id: 'typescript-author', async run(context) {
context.markRunning();
return { outcome: 'completed', reason: 'done', result: context.configuration, artifacts: [], cleanup: { status: 'complete' } };
} };
export default harness;
`);
  const result = await execute(process.execPath, ['--enable-source-maps', runner, join(directory, 'harness.ts'), '--config', './config.ts', '--prompt', 'Run the source'], { cwd: directory });
  const record = JSON.parse(result.stdout.trim());
  assert.equal(record.result.outcome, 'completed');
  assert.deepEqual(record.result.result, { answer: 42 });
  await writeFile(join(directory, 'broken.ts'), 'const value: number = 42;\nthrow new Error("source-position");\n');
  await assert.rejects(execute(process.execPath, ['--enable-source-maps', runner, join(directory, 'broken.ts')], { cwd: directory }), error => {
    assert.match(error.stderr, /broken\.ts:2:/);
    assert.match(error.stderr, /source-position/);
    return true;
  });
});

test('eject exports editable complete TypeScript and binds its dependency to the actual SDK package', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-eject-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { ejectSourceCommand } = await import('../scripts/anyswarm-author.js');
  const result = await ejectSourceCommand({ application: 'example', directory: './editable' }, directory);
  const manifest = JSON.parse(await readFile(join(result.directory, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies['@anyswarm/core'], 'file:./.anyswarm-sdk/core.tgz');
  const provenance = JSON.parse(await readFile(result.provenancePath, 'utf8'));
  assert.match(provenance.sdk.contentSha256, /^[a-f0-9]{64}$/);
  assert.match(provenance.sdk.archiveSha256, /^[a-f0-9]{64}$/);
  assert.equal(provenance.application, 'example');
  const first = await execute(process.execPath, ['--enable-source-maps', runner, result.entryPath], { cwd: result.directory });
  assert.equal(JSON.parse(first.stdout).result.result.message, 'Hello from your TypeScript Harness');
  const business = join(result.directory, 'business.ts');
  await writeFile(business, (await readFile(business, 'utf8')).replace('Hello from your TypeScript Harness', 'Edited outside the repository'));
  const second = await execute(process.execPath, ['--enable-source-maps', runner, result.entryPath], { cwd: result.directory });
  assert.equal(JSON.parse(second.stdout).result.result.message, 'Edited outside the repository');
  await assert.rejects(ejectSourceCommand({ application: 'example', directory: result.directory }, directory), /empty/);
  assert.match(await readFile(business, 'utf8'), /Edited outside the repository/);
});
