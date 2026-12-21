import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { execute, installNativeNotesExample, installNotesExample } from './fixtures/notes-installed-package.js';

test('the frozen installed CLI runs an editable and SDK-bound TypeScript export outside the checkout', {
  skip: !process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE && 'Requires the final candidate archive and its SHA-256',
  timeout: 120_000,
}, async t => {
  const installed = await installNativeNotesExample();
  t.after(installed.close);
  const { directory: cwd, env, metadata } = installed;
  const cli = join(cwd, 'node_modules/.bin/anyswarm');
  const version = await execute(cli, ['--version'], { cwd, env });
  assert.equal(version.stdout.trim(), metadata.version);
  assert.equal(version.stderr, '');
  const help = await execute(cli, ['--help'], { cwd, env });
  assert.match(help.stdout, /Quickstart/);
  assert.match(help.stdout, /eject <name>/);
  assert.equal(help.stderr, '');
  const bare = await execute(cli, [], { cwd, env, timeout: 3000 });
  assert.equal(bare.stdout, help.stdout);
  assert.equal(bare.stderr, '');
  const retired = join(cwd, 'retired');
  await assert.rejects(execute(cli, ['eject', 'super', '--dir', join(retired, 'copy')], { cwd, env }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /super.*retired/i);
    assert.match(error.stderr, /anyswarm eject example --dir/);
    return true;
  });
  await assert.rejects(lstat(retired), { code: 'ENOENT' });
  const target = join(cwd, 'editable');
  await execute(cli, ['eject', 'example', '--dir', target], { cwd, env, timeout: 60_000 });
  const provenance = JSON.parse(await readFile(join(target, 'anyswarm-source.json'), 'utf8'));
  const publishedLock = JSON.parse(await readFile(join(cwd, 'node_modules/.package-lock.json'), 'utf8'));
  assert.equal(provenance.sdk.integrity, publishedLock.packages['node_modules/@anyswarm/core'].integrity);
  const selectedArchive = await readFile(join(target, '.anyswarm-sdk/core.tgz'));
  assert.equal(createHash('sha256').update(selectedArchive).digest('hex'), provenance.sdk.archiveSha256);
  assert.match(provenance.source.commit, /^[a-f0-9]{40}$/);
  await writeFile(join(target, 'config-extra.ts'), 'export const mark = "author test";\n');
  await writeFile(join(target, 'config.ts'), "import { mark } from './config-extra.js';\nexport default { name: mark };\n");
  await execute('npm', ['install', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: target, env, timeout: 60_000,
  });
  const authorCli = join(target, 'node_modules/.bin/anyswarm');
  const run = async () => JSON.parse((await execute(authorCli, ['run', './harness.ts', '--config', './config.ts', '--prompt', 'run exported Harness'],
    { cwd: target, env, timeout: 15_000 })).stdout).result;
  const first = await run();
  assert.equal(first.outcome, 'completed');
  assert.equal(first.result.message, 'Hello, author test');
  const harness = join(target, 'harness.ts');
  await writeFile(harness, `console.log('packaged Harness startup');\n${await readFile(harness, 'utf8')}`);
  const implicit = await execute(authorCli, ['run', './harness.ts'], { cwd: target, env, timeout: 15_000 });
  assert.equal(JSON.parse(implicit.stdout).result.outcome, 'completed');
  assert.match(implicit.stderr, /packaged Harness startup/);
  const business = join(target, 'business.ts');
  await writeFile(business, (await readFile(business, 'utf8')).replace('Hello,', 'Edited,'));
  const edited = await run();
  assert.equal(edited.result.message, 'Edited, author test');
  assert.equal(edited.cleanup.status, 'complete');

  const hostProvenance = join(cwd, 'node_modules/@anyswarm/core/dist/scripts/build-provenance.json');
  const unchangedHostProvenance = await readFile(hostProvenance, 'utf8');
  await writeFile(hostProvenance, unchangedHostProvenance + '\n');
  try {
    await assert.rejects(execute(cli, ['run', './harness.ts'], { cwd: target, env, timeout: 15_000 }), error => {
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /requires its recorded SDK candidate/);
      assert.doesNotMatch(error.stderr, /packaged Harness startup/);
      return true;
    });
  } finally {
    await writeFile(hostProvenance, unchangedHostProvenance);
  }
  const previousArchive = process.env.ANYSWARM_TEST_PREVIOUS_SOURCE_ARCHIVE;
  if (previousArchive) {
    const previous = await installNotesExample({ archive: previousArchive,
      expectedSha256: '42cf0df66db886a48ce1d0fff0a8338d73ff5cb2c80dedb30cdbda1b3d3b5570' });
    t.after(previous.close);
    assert.equal(previous.metadata.version, metadata.version);
    await assert.rejects(execute(join(previous.directory, 'node_modules/.bin/anyswarm'), ['run', './harness.ts'],
      { cwd: target, env, timeout: 15_000 }), error => {
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /SDK provenance|recorded SDK candidate/);
      return true;
    });
  }
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')), 'type'));
  await assert.rejects(execute(cli, ['eject', 'example', '--dir', target], { cwd, env }), /empty/);

  // The invoked host remains the real candidate. Only the SDK reached by ESM changes.
  const importOnlyTarget = join(cwd, 'import-only');
  await execute(cli, ['eject', 'example', '--dir', importOnlyTarget], { cwd, env });
  const importOnlySdk = join(importOnlyTarget, 'node_modules/@anyswarm/core');
  await mkdir(importOnlySdk, { recursive: true });
  await writeFile(join(importOnlySdk, 'package.json'), JSON.stringify({
    name: '@anyswarm/core', version: metadata.version, exports: { '.': { import: './index.mjs' } },
  }));
  await writeFile(join(importOnlySdk, 'index.mjs'), "console.error('replacement SDK evaluated'); export const value = 42;");
  const importOnlyHarness = join(importOnlyTarget, 'harness.ts');
  await writeFile(importOnlyHarness, `import { value } from '@anyswarm/core';
console.error('exported Harness evaluated');
export default { apiVersion: 1, id: 'import-only-test', async run(context) {
  context.markRunning();
  return { outcome: 'completed', reason: 'done', result: value, artifacts: [], cleanup: { status: 'complete' } };
} };
`);
  await assert.rejects(execute(cli, ['run', './harness.ts'], { cwd: importOnlyTarget, env, timeout: 15_000 }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /requires its recorded SDK candidate/);
    assert.doesNotMatch(error.stderr, /evaluated/);
    return true;
  });
  const nested = join(target, 'nested');
  await mkdir(join(nested, 'node_modules/@anyswarm'), { recursive: true });
  await cp(importOnlySdk, join(nested, 'node_modules/@anyswarm/core'), { recursive: true });
  await writeFile(join(nested, 'module.ts'), "export { value } from '@anyswarm/core';");
  await writeFile(join(target, 'harness.ts'), "await import('./nested/module.js');");
  await assert.rejects(execute(authorCli, ['run', './harness.ts'], { cwd: target, env, timeout: 15_000 }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /requires its recorded SDK candidate/);
    assert.doesNotMatch(error.stderr, /replacement SDK evaluated/);
    return true;
  });
  t.diagnostic(`source=${provenance.source.commit} candidate=${metadata.sha256} exported-sdk=${provenance.sdk.archiveSha256}`);
});
test('the frozen installed Code app exports an editable working TypeScript entry', {
  skip: !process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE && 'Requires the final candidate archive and its SHA-256',
  timeout: 90_000,
}, async t => {
  const installed = await installNativeNotesExample();
  t.after(installed.close);
  const { directory, env, metadata } = installed;
  const cwd = join(directory, 'ordinary-project');
  await mkdir(cwd);
  await writeFile(join(cwd, 'index.mjs'), 'export const value = 42;\n');
  const target = join(directory, 'editable-code');
  await execute(join(directory, 'node_modules/.bin/anyswarm'), ['eject', 'code', '--dir', target], { cwd, env, timeout: 60_000 });
  await execute('npm', ['install', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: target, env, timeout: 60_000,
  });
  const module = join(target, 'project.ts');
  const source = await readFile(module, 'utf8');
  const config = join(target, 'local.ts');
  await writeFile(config, "export default { sandbox: {}, models: {}, image: 'not-allocated', maxEditors: 3 };\n");
  const cli = join(target, 'node_modules/.bin/anyswarm');
  const run = () => execute(cli, ['run', './project.ts', '--mode', 'foreground', '--cwd', cwd, '--config', config,
    '--output-dir', join(directory, 'reports'), '--prompt', 'Run the local application source'], { cwd: target, env, timeout: 15_000 });
  await assert.rejects(run(), error => /Use one or two Code editors/.test(error.stdout + error.stderr));
  await writeFile(module, source.replace('Use one or two Code editors', 'The edited Code source handled this request'));
  await assert.rejects(run(), error => /The edited Code source handled this request/.test(error.stdout + error.stderr));
  assert.equal(await readFile(join(cwd, 'index.mjs'), 'utf8'), 'export const value = 42;\n');
  t.diagnostic('Candidate archive SHA-256 ' + metadata.sha256);
});
