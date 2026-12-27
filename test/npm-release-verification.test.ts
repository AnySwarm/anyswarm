import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execute, preparePackageArchive } from './fixtures/package-archive.js';

const { verifyNpmRelease } = await import(new URL('../../.github/verify-npm-release.mjs', import.meta.url).href);

test('published-package verification installs the frozen Program package by name from a cold registry', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-public-package-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(directory);
  await execute('tar', ['-xzf', archive, '-C', directory]);
  const root = join(directory, 'package');
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const version: string = manifest.version;
  const channel = version.includes('-next.') ? 'next' : 'latest';
  let bytes = await readFile(archive);
  let servedBytes = bytes;
  let tarballRequests = 0;
  let selectedVersion = version;
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (path === '/@anyswarm/core') {
      const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        name: manifest.name, 'dist-tags': { [channel]: selectedVersion },
        versions: { [version]: { ...manifest, dist: { tarball: registry + '/core.tgz', integrity } } },
      }));
    } else if (path === '/core.tgz') {
      tarballRequests++;
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(servedBytes);
    } else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const registry = 'http://127.0.0.1:' + address.port;
  const verify = (file = archive) => verifyNpmRelease({ archive: file, version, channel, registry });
  const result = await verify();
  assert.deepEqual(result, { version, channel, sha256: createHash('sha256').update(bytes).digest('hex'), sdk: 'passed', cli: 'passed' });
  assert.ok(tarballRequests >= 3, 'download plus two independent cold-cache npm installs must request the archive');

  await t.test('registry metadata alone cannot hide unavailable or different archive content', async () => {
    servedBytes = Buffer.from('a different public tarball');
    await assert.rejects(verify(), /tarball differs/);
    servedBytes = bytes;
    selectedVersion = 'wrong-version';
    await assert.rejects(verify(), /identity, integrity or distribution tag/);
    selectedVersion = version;
  });

  // Recompute metadata and serve a modified copy. The verifier must still
  // reject these candidates when their public and expected bytes match.
  async function rejectModified(change: () => Promise<void>, reason: RegExp) {
    await rm(root, { recursive: true });
    await execute('tar', ['-xzf', archive, '-C', directory]);
    await change();
    const modified = join(directory, 'negative.tgz');
    await execute('tar', ['-czf', modified, '-C', directory, 'package']);
    bytes = servedBytes = await readFile(modified);
    await assert.rejects(verify(modified), reason);
  }
  await t.test('the SDK cannot re-export a legacy Runtime', () => rejectModified(
    () => appendFile(join(root, 'dist/src/core/index.js'), '\nexport function createRuntime() {}\n'),
    /createRuntime/,
  ));
  await t.test('a dormant legacy implementation must also be absent', () => rejectModified(
    () => writeFile(join(root, 'dist/src/core/runtime.js'), 'export {};\n'),
    /dist\/src\/core\/runtime\.js/,
  ));
  await t.test('both installation modes must run the expected CLI version', () => rejectModified(
    () => writeFile(join(root, manifest.bin.anyswarm), '#!/usr/bin/env node\nconsole.log("wrong-version");\n'),
    /CLI reports a different version/,
  ));
});
