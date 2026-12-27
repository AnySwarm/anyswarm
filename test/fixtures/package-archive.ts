import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

export const execute = promisify(execFile);
const repository = resolve(import.meta.dirname, '../../..');

type ArchiveSelection = { archive?: string; expectedSha256?: string };

// Select and snapshot the actual package before audits or installation consume it.
export async function preparePackageArchive(directory: string, { archive: frozenArchive, expectedSha256 }: ArchiveSelection = {
  archive: process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE,
  expectedSha256: process.env.ANYSWARM_TEST_PACKAGE_SHA256,
}) {
  let archive;
  if (frozenArchive !== undefined || expectedSha256 !== undefined) {
    if (typeof frozenArchive !== 'string' || !frozenArchive || typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
      throw Object.assign(new Error('Frozen package requires an archive and expected SHA-256'), { code: 'INVALID_FROZEN_PACKAGE' });
    }
    // Verify the snapshot, then install these exact bytes even if the original file changes.
    const bytes = await readFile(resolve(frozenArchive));
    if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
      throw Object.assign(new Error('Frozen package digest does not match'), { code: 'FROZEN_PACKAGE_DIGEST_MISMATCH' });
    }
    archive = join(directory, 'frozen-package.tgz');
    await writeFile(archive, bytes, { flag: 'wx', mode: 0o600 });
  } else {
    const packed = await execute('npm', ['run', '--silent', 'pack:release', '--', directory, '--skip-build'],
      { cwd: repository, timeout: 60_000, maxBuffer: 4 * 1024 ** 2 });
    archive = packed.stdout.trim();
  }
  return { archive };
}
