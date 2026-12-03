import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const publishScript = fileURLToPath(new URL('../../.github/publish-npm-release.sh', import.meta.url));
const version = '0.5.1';

test('the release job publishes exact bytes once and protects npm latest', {
  skip: process.platform !== 'linux' && 'The publication job runs on Ubuntu',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-npm-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = join(directory, 'release.tgz');
  const registry = join(directory, 'registry.json');
  const publishResult = join(directory, 'published.json');
  const calls = join(directory, 'publish-calls');
  const bytes = Buffer.from('verified release bytes');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const manifest = (latest: string, releaseIntegrity?: string | null) => JSON.stringify({
    'dist-tags': { latest },
    versions: releaseIntegrity === undefined ? {} : { [version]: { dist: { integrity: releaseIntegrity } } },
  });

  await Promise.all([
    writeFile(archive, bytes),
    writeFile(publishResult, manifest(version, integrity)),
    writeFile(join(directory, 'curl'), '#!/bin/sh\ncat "$REGISTRY_FIXTURE"\n', { mode: 0o700 }),
    writeFile(join(directory, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o700 }),
    writeFile(join(directory, 'npm'), [
      '#!/bin/sh',
      'set -eu',
      'test "$1" = publish',
      'test "$2" = "$ARCHIVE"',
      'printf "%s\\n" "$*" >> "$PUBLISH_CALLS"',
      'cp "$PUBLISH_RESULT" "$REGISTRY_FIXTURE"',
      '',
    ].join('\n'), { mode: 0o700 }),
  ]);

  const env = {
    PATH: directory + ':' + process.env.PATH,
    ARCHIVE: archive,
    VERSION: version,
    REGISTRY_FIXTURE: registry,
    PUBLISH_RESULT: publishResult,
    PUBLISH_CALLS: calls,
  };
  const scenarios = [
    { name: 'publish an unused version', latest: '0.5.0', callsNpm: true, status: 0 },
    { name: 'skip a version already verified on npm', latest: version, integrity, status: 0 },
    { name: 'refuse conflicting bytes', latest: version, integrity: 'sha512-other', status: 1, message: /different bytes/ },
    { name: 'refuse unverified existing bytes', latest: '0.5.0', integrity: null, status: 1, message: /different bytes/ },
    { name: 'refuse a downgrade of latest', latest: '0.5.10', status: 1, message: /Refusing to move/ },
    { name: 'wait when latest is visible before the archive', latest: version, status: 1, message: /still unverified/ },
    { name: 'report a missing promotion', latest: '0.5.0', integrity, status: 1, message: /update the dist-tag separately/ },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      await writeFile(registry, manifest(scenario.latest, scenario.integrity));
      await writeFile(calls, '');
      const result = spawnSync('bash', [publishScript], { env, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, scenario.status, result.stderr + result.stdout);
      assert.match(result.stdout, scenario.message ?? /Verified @anyswarm\/core/);
      assert.equal((await readFile(calls, 'utf8')).trim(), scenario.callsNpm
        ? 'publish ' + archive + ' --registry https://registry.npmjs.org --access public --tag latest --ignore-scripts'
        : '');
    });
  }
});
