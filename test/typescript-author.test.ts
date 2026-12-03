import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { HarnessRpcClient } from '../src/core/index.js';
import { preparePackageArchive } from './fixtures/notes-installed-package.js';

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
  const result = await execute(process.execPath, ['--enable-source-maps', runner, join(directory, 'harness.ts'), '--rpc', '用户输入'], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout), { value: 42, sdk: 'function', args: ['--rpc', '用户输入'] });
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')), { type: 'commonjs' });
});

test('explicit JavaScript Harness paths fall back to source file URLs and prefer existing compiled files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-file-url-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'input');
  await mkdir(input);
  await writeFile(join(directory, 'value.ts'), 'export const value: string = "source";\n');
  const cli = resolve(import.meta.dirname, '../scripts/anyswarm.js');
  const harness = (expression: string) => `export default { apiVersion: 1, id: 'file-url-entry', async run() {
    return {outcome:'completed', reason:'done', result:${expression}, artifacts:[], cleanup:{status:'complete'}};
  } };`;
  for (const [compiled, source] of [['entry # 空.js', 'entry # 空.ts'], ['entry # 空.mjs', 'entry # 空.mts']]) {
    await writeFile(join(directory, source), `import {value} from './value.js';\n${harness('value')}`);
    const args = [cli, '--harness', './' + compiled, '--cwd', input, '--prompt', 'Load source', '--output-dir', './runs'];
    const first = await execute(process.execPath, args, {cwd: directory, timeout: 5_000});
    assert.equal(JSON.parse(first.stdout).result.result, 'source');
    await writeFile(join(directory, compiled), harness('"compiled"'));
    const second = await execute(process.execPath, args, {cwd: directory, timeout: 5_000});
    assert.equal(JSON.parse(second.stdout).result.result, 'compiled');
  }
});

test('the installed four-file TypeScript RPC example reaches Run startup without compilation', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-first-source-installed-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const {archive} = await preparePackageArchive(directory);
  await writeFile(join(directory, 'package.json'), JSON.stringify({private: true, type: 'module'}));
  await execute('npm', ['install', '--offline', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', archive],
    {cwd: directory, timeout: 60_000, maxBuffer: 4 * 1024 ** 2});
  const source = join(directory, 'source');
  const input = join(directory, 'input');
  await Promise.all([mkdir(source), mkdir(input)]);
  for (const name of ['config', 'handoff', 'harness', 'session']) {
    await copyFile(join(directory, 'node_modules/@anyswarm/core/examples/first-harness', name + '.ts'), join(source, name + '.ts'));
  }
  assert.deepEqual((await readdir(source)).sort(), ['config.ts', 'handoff.ts', 'harness.ts', 'session.ts']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !name.startsWith('ANYSWARM_') && !name.startsWith('OPEN_SANDBOX_') && name !== 'NODE_OPTIONS' && name !== 'NODE_PATH'));
  Object.assign(env, {
    PATH: join(directory, 'node_modules/.bin') + ':' + process.env.PATH,
    XDG_STATE_HOME: join(directory, 'state'), ANYSWARM_CONFIG_DIR: join(directory, 'config'),
    ANYSWARM_LIFECYCLE_URL: 'http://lifecycle.invalid/v1',
    // Reject before creating a Runtime. This regression checks source/RPC startup;
    // installed real-Worker acceptance separately covers questions and output.
    ANYSWARM_MODEL_PROTOCOL: 'unsupported-source-entry-probe',
  });
  const child = spawn(join(directory, 'node_modules/.bin/anyswarm'),
    ['run', './session.ts', '--rpc', input, 'Prepare a release handoff.'],
    {cwd: source, env, stdio: 'pipe', signal: AbortSignal.timeout(10_000)});
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const closed = once(child, 'close');
  let output = '', diagnostics = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {output += chunk;});
  child.stderr.setEncoding('utf8').on('data', chunk => {diagnostics += chunk;});
  const [code] = await closed;
  assert.equal(code, 1, output + diagnostics);
  const result = JSON.parse(output);
  assert.equal(result.harness.id, 'first-harness');
  assert.equal(result.outcome, 'failed');
  assert.ok(result.operations.some(operation => operation.operation === 'start' && operation.status === 'confirmed'));
  assert.notEqual(result.failure?.code, 'HARNESS_MODULE_LOAD_FAILED');
  assert.doesNotMatch(diagnostics, /RPC transport closed|HARNESS_MODULE_LOAD_FAILED/);
  assert.equal(JSON.parse(await readFile(result.reportPath, 'utf8')).runId, result.runId);
  assert.deepEqual((await readdir(source)).sort(), ['config.ts', 'handoff.ts', 'harness.ts', 'session.ts']);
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
  await writeFile(join(directory, 'run-error.ts'), `export default { apiVersion: 1, id: 'source-error', async run() {
throw new Error('run-source-position');
} };`);
  await assert.rejects(execute(process.execPath, ['--enable-source-maps', runner, join(directory, 'run-error.ts')], { cwd: directory }), error => {
    assert.match(error.stderr, /run-error\.ts:2:/);
    assert.match(error.stderr, /run-source-position/);
    return true;
  });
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
  assert.equal(provenance.schema, 2);
  assert.match(provenance.sdk.content.sha256, /^[a-f0-9]{64}$/);
  assert.match(provenance.sdk.archiveSha256, /^[a-f0-9]{64}$/);
  assert.equal(provenance.application, 'example');
  const first = await execute(process.execPath, ['--enable-source-maps', runner, result.entryPath], { cwd: result.directory });
  assert.equal(JSON.parse(first.stdout).result.result.message, 'Hello from your TypeScript Harness');
  const business = join(result.directory, 'business.ts');
  await writeFile(business, (await readFile(business, 'utf8')).replace('Hello from your TypeScript Harness', 'Edited outside the repository'));
  const second = await execute(process.execPath, ['--enable-source-maps', runner, result.entryPath], { cwd: result.directory });
  assert.equal(JSON.parse(second.stdout).result.result.message, 'Edited outside the repository');
  const { content, ...sdk } = provenance.sdk;
  await writeFile(result.provenancePath, JSON.stringify({
    ...provenance, schema: 1, sdk: { ...sdk, contentSha256: content.sha256, files: content.files },
  }));
  const versionOne = await execute(process.execPath, [runner, result.entryPath], { cwd: result.directory });
  assert.equal(JSON.parse(versionOne.stdout).result.result.message, 'Edited outside the repository');
  await assert.rejects(ejectSourceCommand({ application: 'example', directory: result.directory }, directory), /empty/);
  assert.match(await readFile(business, 'utf8'), /Edited outside the repository/);
  const replacement = join(result.directory, 'node_modules/@anyswarm/core');
  await mkdir(replacement, { recursive: true });
  await writeFile(join(replacement, 'package.json'), JSON.stringify({ name: '@anyswarm/core', version: '0.5.0', exports: './index.js' }));
  await writeFile(join(replacement, 'index.js'), 'module.exports = {};');
  await assert.rejects(execute(process.execPath, [runner, result.entryPath], { cwd: result.directory }), error => {
    assert.match(error.stderr, /requires its recorded SDK candidate/);
    return true;
  });
});

test('source RPC keeps module diagnostics off the JSONL transport', { timeout: 15_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-rpc-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'config.ts'), "console.log('config imported');\nexport default { answer: 42 };\n");
  await writeFile(join(directory, 'harness.ts'), `import type { Harness } from '@anyswarm/core';
console.log('harness imported');
const harness: Harness = { apiVersion: 1, id: 'rpc-author', async run(context) {
  context.markRunning();
  return { outcome: 'completed', reason: 'done', result: context.configuration, artifacts: [], cleanup: { status: 'complete' } };
} };
export default harness;
`);
  const child = spawn(process.execPath, [runner, './harness.ts', '--mode', 'rpc', '--config', './config.ts'], { cwd: directory });
  t.after(() => { child.kill(); });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const exited = once(child, 'close');
  const session = new HarnessRpcClient(child, { timeoutMs: 5_000 });
  await session.ready;
  await session.start({ cwd: directory, prompt: 'Use source configuration' }, { requestId: 'source-rpc' });
  assert.deepEqual((await session.completion)?.result, { answer: 42 });
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  assert.match(diagnostics, /harness imported/);
  assert.match(diagnostics, /config imported/);
});

test('default source foreground keeps startup and Run diagnostics off stdout while plain scripts retain their output', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-foreground-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'harness.ts'), `
console.log('module diagnostic');
export default { apiVersion: 1, id: 'default-foreground', async run(context) {
  console.log('run diagnostic');
  context.markRunning();
  return { outcome: 'completed', reason: 'done', artifacts: [], cleanup: { status: 'complete' } };
} };
`);
  await writeFile(join(directory, 'script.ts'), "console.log('plain script output');\n");
  const cli = resolve(import.meta.dirname, '../scripts/anyswarm.js');
  const result = await execute(process.execPath, [cli, 'run', './harness.ts'], { cwd: directory });
  assert.equal(JSON.parse(result.stdout).result.outcome, 'completed');
  assert.match(result.stderr, /module diagnostic/);
  assert.match(result.stderr, /run diagnostic/);
  const plain = await execute(process.execPath, [cli, 'run', './script.ts'], { cwd: directory });
  assert.equal(plain.stdout, 'plain script output\n');
  await writeFile(join(directory, 'script.ts'), "export default 'plain value';\nconsole.log('plain script with direct exit');\nprocess.exit(0);\n");
  const earlyExit = await execute(process.execPath, [cli, 'run', './script.ts'], { cwd: directory });
  assert.equal(earlyExit.stdout, 'plain script with direct exit\n');
});

for (const [filename, exports, readInput = "const [reply] = await once(process.stdin, 'data');"] of [
  ['prompt.ts', 'export const name: string = "script";'],
  ['prompt-default.ts', 'export default { name: "ordinary script" };'],
  ['prompt-read.ts', 'export default { name: "ordinary script" };', `
let reply;
while ((reply = process.stdin.read()) === null) await new Promise(resolve => setTimeout(resolve, 10));`],
  ['prompt.mjs', 'export default "plain value";']]) {
  test(`${filename} can prompt on stdout before its top-level input completes`, { timeout: 10_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'anys-source-prompt-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, filename), `import { once } from 'node:events';
console.log('ready for input');
${readInput}
console.log(reply.toString().trim());
${exports}
`);
    const cli = resolve(import.meta.dirname, '../scripts/anyswarm.js');
    const child = spawn(process.execPath, [cli, 'run', filename], { cwd: directory });
    t.after(() => { child.kill(); });
    const exited = once(child, 'close');
    const ready = once(child.stdout, 'data');
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    await ready;
    assert.equal(output, 'ready for input\n');
    child.stdin.end('received\n');
    assert.deepEqual(await exited, [0, null]);
    assert.equal(output, 'ready for input\nreceived\n');
  });
}

test('explicit exit while importing source does not block on a backpressured stdout pipe', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-source-exit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = resolve(import.meta.dirname, '../scripts/anyswarm.js');
  for (const beforeExit of ['', "process.stdin.on('data', () => {});"]) {
    await writeFile(join(directory, 'exit.ts'), `export default {};
process.stdout.write('large script output\\n' + 'x'.repeat(512 * 1024));
${beforeExit}
process.exit(0);
`);
    const result = await execute(process.execPath, [cli, 'run', './exit.ts'], { cwd: directory, timeout: 5_000 });
    assert.match(result.stdout, /^large script output\n/);
  }
});

test('cleanup recovery and the repository foreground runner load TypeScript configuration imports', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-ts-entry-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'codes.ts'), 'export enum Failure { Expected = "CONFIG_REACHED" }\n');
  await writeFile(join(directory, 'config.ts'), `import { Failure } from './codes.js';
throw Object.assign(new Error('fixture rejects before opening resources'), { code: Failure.Expected });
`);
  const command = (entry: string, args: string[]) => execute(process.execPath,
    [resolve(import.meta.dirname, '../scripts', entry), ...args, '--config', './config.ts'], { cwd: directory });
  await assert.rejects(command('anyswarm.js', ['recover', '--run-dir', './missing']), error => {
    assert.deepEqual(JSON.parse(error.stdout), { cleanup: 'pending', error: 'CONFIG_REACHED' });
    return error.code === 1;
  });
  await assert.rejects(command('run-harness.js', []), error => {
    assert.match(error.stderr, /"code":"CONFIG_REACHED"/);
    return error.code === 1;
  });
});

test('ordinary source runs omit installed dependencies while Git-tracked source paths retain their capture semantics', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anys-author-capture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'node_modules', 'large-package'), { recursive: true });
  await writeFile(join(directory, 'node_modules', 'large-package', 'large.bin'), Buffer.alloc(3 * 1024 * 1024));
  await mkdir(join(directory, '.anyswarm-sdk'));
  await writeFile(join(directory, '.anyswarm-sdk', 'core.tgz'), 'tracked-sdk-source');
  await writeFile(join(directory, 'harness.ts'), `export default { apiVersion: 1, id: 'capture-author', async run(context) {
context.markRunning(); return { outcome: 'completed', reason: 'done', artifacts: [], cleanup: { status: 'complete' } }; } };`);
  const first = await execute(process.execPath, [runner, join(directory, 'harness.ts')], { cwd: directory });
  let report = JSON.parse(first.stdout).result;
  let manifest = JSON.parse(await readFile(report.initial.manifestPath, 'utf8'));
  assert.deepEqual(manifest.map(file => file.path), ['harness.ts']);
  await execute('git', ['init', '--quiet'], { cwd: directory });
  await execute('git', ['add', 'harness.ts', '.anyswarm-sdk/core.tgz'], { cwd: directory });
  const second = await execute(process.execPath, [runner, join(directory, 'harness.ts')], { cwd: directory });
  report = JSON.parse(second.stdout).result;
  manifest = JSON.parse(await readFile(report.initial.manifestPath, 'utf8'));
  assert.deepEqual(manifest.map(file => file.path), ['.anyswarm-sdk/core.tgz', 'harness.ts']);
});
