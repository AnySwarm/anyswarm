import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute, preparePackageArchive } from './fixtures/notes-installed-package.js';

test('the SDK archive ships native execution without host plugins or marketplace metadata', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'anyswarm-package-contents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(dir);
  const { stdout } = await execute('tar', ['-tzf', archive], { timeout: 10_000 });
  const paths = new Set(stdout.trim().split('\n').map(path => path.replace(/^package\//, '')));
  for (const file of ['scripts/anyswarm.js', 'src/native/codex.js', 'src/native/pi.js', 'src/native/mcp.js']) {
    assert.ok(paths.has('dist/' + file), 'Missing ' + file);
  }
  for (const path of paths) assert.doesNotMatch(path, /^(?:dist\/)?(?:\.agents\/)?plugins\//);
});
