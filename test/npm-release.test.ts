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
  const preview = '0.6.0-next.123.g091ec69e3342';
  const previousPreview = '0.6.0-next.122.g091ec69e3342';
  const manifest = (latest: string, releaseIntegrity?: string | null, next?: string, selectedVersion = version) => JSON.stringify({
    'dist-tags': { latest, ...(next ? { next } : {}) },
    versions: releaseIntegrity === undefined ? {} : { [selectedVersion]: { dist: { integrity: releaseIntegrity } } },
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
      'if [ "${PUBLISH_WRITE:-1}" = 1 ]; then cp "$PUBLISH_RESULT" "$REGISTRY_FIXTURE"; fi',
      'exit "${PUBLISH_EXIT:-0}"',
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
    { name: 'preserve next when publishing stable', latest: '0.5.0', next: previousPreview, callsNpm: true, status: 0 },
    { name: 'recover a lost successful publish receipt', latest: '0.5.0', publishExit: '7', callsNpm: true, status: 0 },
    { name: 'do not publish twice after a failed publish', latest: '0.5.0', publishWrite: '0', publishExit: '7', callsNpm: true, status: 1, message: /still unverified/ },
    { name: 'publish the first next without changing latest', latest: version, channel: 'next', version: preview, callsNpm: true, status: 0 },
    { name: 'advance only next', latest: version, next: previousPreview, channel: 'next', version: preview, callsNpm: true, status: 0 },
    { name: 'retry the exact next bytes without republishing', latest: version, next: preview, channel: 'next', version: preview, integrity, status: 0 },
    { name: 'reject different bytes for a next version', latest: version, next: preview, channel: 'next', version: preview, integrity: 'sha512-other', status: 1, message: /different bytes/ },
    { name: 'refuse an older next workflow run', latest: version, next: '0.6.0-next.124.g091ec69e3342', channel: 'next', version: preview, status: 1, message: /Refusing to move/ },
    { name: 'refuse a preview older than the released line', latest: '0.6.0', channel: 'next', version: preview, status: 1, message: /must be newer/ },
    { name: 'detect a next publication changing latest', latest: version, channel: 'next', version: preview, afterLatest: '0.5.2', callsNpm: true, status: 1, message: /latest changed/ },
    { name: 'reject sending a preview to latest', latest: version, version: preview, status: 1, message: /cannot be published/ },
    { name: 'reject sending a stable version to next', latest: '0.5.0', channel: 'next', status: 1, message: /cannot be published/ },
    { name: 'reject an unsupported existing next tag', latest: version, next: '0.6.0-beta.1', channel: 'next', version: preview, status: 1, message: /Unsupported release version/ },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const selectedVersion = scenario.version ?? version;
      const channel = scenario.channel ?? 'latest';
      await writeFile(registry, manifest(scenario.latest, scenario.integrity, scenario.next, selectedVersion));
      await writeFile(publishResult, manifest(scenario.afterLatest ?? (channel === 'latest' ? selectedVersion : scenario.latest),
        integrity, channel === 'next' ? selectedVersion : scenario.next, selectedVersion));
      await writeFile(calls, '');
      const result = spawnSync('bash', [publishScript], { env: { ...env, VERSION: selectedVersion, DIST_TAG: channel,
        PUBLISH_EXIT: scenario.publishExit ?? '0', PUBLISH_WRITE: scenario.publishWrite ?? '1' }, encoding: 'utf8', timeout: 10_000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, scenario.status, result.stderr + result.stdout);
      assert.match(result.stdout + result.stderr, scenario.message ?? /Verified @anyswarm\/core/);
      assert.equal((await readFile(calls, 'utf8')).trim(), scenario.callsNpm
        ? 'publish ' + archive + ' --registry https://registry.npmjs.org --access public --tag ' + channel + ' --ignore-scripts'
        : '');
    });
  }
});
