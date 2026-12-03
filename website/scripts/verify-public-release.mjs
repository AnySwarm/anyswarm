import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, readManifest } from './docs-release.mjs';

const manifest = readManifest();
const tag = 'v' + manifest.version;
const tagRevision = git(['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']).trim();
if (tagRevision !== manifest.packageRevision) {
  throw new Error('The stable documentation packageRevision must match the published ' + tag + ' tag.');
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error('Could not verify stable documentation input: HTTP ' + response.status + ' at ' + url);
  return Buffer.from(await response.arrayBuffer());
}

const registry = 'https://registry.npmjs.org/';
const release = JSON.parse(await download(registry + encodeURIComponent('@anyswarm/core') + '/' + manifest.version));
if (release.name !== '@anyswarm/core' || release.version !== manifest.version ||
    new URL(release.dist?.tarball).origin !== new URL(registry).origin) {
  throw new Error('The public registry did not return the exact documented package and version.');
}
const archive = await download(release.dist.tarball);
const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
if (release.dist.integrity !== integrity) throw new Error('The registry archive does not match its published integrity.');
const filename = 'luna-shi-anyswarm-' + manifest.version + '.tgz';
const checksums = (await download('https://github.com/AnySwarm/anyswarm/releases/download/' + tag + '/SHA256SUMS')).toString('utf8');
const expected = checksums.split(/\r?\n/).map(line => /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line))
  .find(match => match?.[2] === filename)?.[1];
const digest = createHash('sha256').update(archive).digest('hex');
if (!expected || digest !== expected) {
  throw new Error('The public registry archive is not the canonical GitHub ' + tag + ' archive.');
}
const directory = mkdtempSync(join(tmpdir(), 'anyswarm-docs-release-'));
try {
  const path = join(directory, filename);
  writeFileSync(path, archive);
  const installedManifest = JSON.parse(execFileSync('tar', ['-xzOf', path, 'package/package.json'], { encoding: 'utf8' }));
  if (installedManifest.name !== '@anyswarm/core' || installedManifest.version !== manifest.version) {
    throw new Error('The downloaded package does not contain the documented name and version.');
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log('Verified public @anyswarm/core@' + manifest.version + ' (' + digest + '), source ' + manifest.packageRevision + '.');
