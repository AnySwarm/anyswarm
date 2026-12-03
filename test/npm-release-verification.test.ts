import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const { verifyNpmRelease } = await import(new URL('../../.github/verify-npm-release.mjs', import.meta.url).href);
const execute = promisify(execFile);

test('published-package verification downloads actual bytes and installs SDK and CLI from a cold registry', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-public-package-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packageDirectory = join(directory, 'package');
  await mkdir(packageDirectory);
  const version = '0.6.0-next.123.g091ec69e3342';
  const manifest = { name: '@anyswarm/core', version, type: 'module', exports: './index.js', bin: { anyswarm: './cli.js' } };
  await writeFile(join(packageDirectory, 'package.json'), JSON.stringify(manifest));
  const archive = join(directory, 'candidate.tgz');
  let bytes, servedBytes, registry, integrity;
  let tarballRequests = 0;
  let selectedVersion = version;
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (path === '/@anyswarm/core') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        name: manifest.name, 'dist-tags': { latest: '0.5.1', next: selectedVersion },
        versions: { [version]: { ...manifest, dist: { tarball: `${registry}/core.tgz`, integrity } } },
      }));
    } else if (path === '/core.tgz') {
      tarballRequests++;
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(servedBytes);
    } else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  registry = `http://127.0.0.1:${server.address().port}`;
  const pack = async ({ exports = true, reportedVersion = version } = {}) => {
    await writeFile(join(packageDirectory, 'index.js'), exports
      ? 'export function createSandbox() {}\nexport function createHarnessSession() {}\n'
      : 'export const missingPublicSdk = true;\n');
    await writeFile(join(packageDirectory, 'cli.js'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(reportedVersion)});\n`, { mode: 0o755 });
    await execute('tar', ['-czf', archive, '-C', directory, 'package']);
    bytes = await readFile(archive);
    servedBytes = bytes;
    integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  };
  const verify = () => verifyNpmRelease({ archive, version, channel: 'next', registry });
  await pack();
  const result = await verify();
  assert.deepEqual(result, { version, channel: 'next', sha256: createHash('sha256').update(bytes).digest('hex'), sdk: 'passed', cli: 'passed' });
  assert.ok(tarballRequests >= 3, 'download plus two independent cold-cache npm installs must request the archive');

  await t.test('registry metadata alone cannot hide unavailable or different archive content', async () => {
    servedBytes = Buffer.from('a different public tarball');
    await assert.rejects(verify(), /tarball differs/);
    servedBytes = bytes;
    selectedVersion = '0.6.0-next.124.g091ec69e3342';
    await assert.rejects(verify(), /identity, integrity or distribution tag/);
    selectedVersion = version;
  });
  await t.test('a real installed SDK must expose the public imports', async () => {
    await pack({ exports: false });
    await assert.rejects(verify(), /does not provide an export named/);
  });
  await t.test('both installation modes must run the expected CLI version', async () => {
    await pack({ reportedVersion: '0.5.1' });
    await assert.rejects(verify(), /CLI reports a different version/);
  });
});
