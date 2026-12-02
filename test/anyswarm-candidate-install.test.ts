import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { execute, installNativeNotesExample } from './fixtures/notes-installed-package.js';

test('the frozen installed CLI runs an editable and SDK-bound TypeScript export outside the checkout', {
  skip: !process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE && 'Requires the final candidate archive and its SHA-256',
  timeout: 120_000,
}, async t => {
  const installed = await installNativeNotesExample();
  t.after(installed.close);
  const { directory: cwd, env, metadata } = installed;
  const cli = join(cwd, 'node_modules/.bin/anys');
  const longName = join(cwd, 'node_modules/.bin/anyswarm');
  assert.equal(await realpath(cli), await realpath(longName));
  for (const name of [cli, longName]) {
    const version = await execute(name, ['--version'], { cwd, env });
    assert.equal(version.stdout.trim(), metadata.version);
    assert.equal(version.stderr, '');
    const help = await execute(name, ['--help'], { cwd, env });
    assert.match(help.stdout, /Swarm Cockpit/);
    assert.match(help.stdout, /eject <code\|autoresearch\|super\|example>/);
    assert.equal(help.stderr, '');
  }
  await assert.rejects(execute(cli, [], { cwd, env, timeout: 3000 }), error => {
    assert.equal(error.code, 2);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /terminal/);
    return true;
  });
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
  const authorCli = join(target, 'node_modules/.bin/anys');
  const run = async () => JSON.parse((await execute(authorCli, ['run', './harness.ts', '--config', './config.ts', '--prompt', 'run exported Harness'],
    { cwd: target, env, timeout: 15_000 })).stdout).result;
  const first = await run();
  assert.equal(first.outcome, 'completed');
  assert.equal(first.result.message, 'Hello, author test');
  const business = join(target, 'business.ts');
  await writeFile(business, (await readFile(business, 'utf8')).replace('Hello,', 'Edited,'));
  const edited = await run();
  assert.equal(edited.result.message, 'Edited, author test');
  assert.equal(edited.cleanup.status, 'complete');
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')), 'type'));
  await assert.rejects(execute(cli, ['eject', 'example', '--dir', target], { cwd, env }), /empty/);
  t.diagnostic(`source=${provenance.source.commit} candidate=${metadata.sha256} exported-sdk=${provenance.sdk.archiveSha256}`);
});
