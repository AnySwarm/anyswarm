import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute, preparePackageArchive } from './fixtures/notes-installed-package.js';

test('the SDK archive retains native execution and six source templates without retired application files', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'anyswarm-package-contents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(dir);
  const { stdout } = await execute('tar', ['-tzf', archive], { timeout: 10_000 });
  const paths = new Set(stdout.trim().split('\n').map(path => path.replace(/^package\//, '')));
  for (const file of ['scripts/anyswarm.js', 'src/native/codex.js', 'src/native/pi.js', 'src/native/mcp.js']) {
    assert.ok(paths.has('dist/' + file), 'Missing ' + file);
  }
  for (const path of paths) {
    assert.doesNotMatch(path, /^(?:dist\/)?(?:(?:\.agents\/)?plugins|examples\/super)\//);
  }
  for (const file of ['designs/repository-layout.md', 'architecture/27-personal.md', 'architecture/prompts/21-personal.md']) {
    assert.ok(!paths.has('docs/' + file), 'Retired document ' + file);
  }
  const manifests = [...paths].filter(path => /^examples\/[^/]+\/eject\.json$/.test(path));
  assert.deepEqual(manifests.sort(), ['authoring', 'autoresearch', 'code', 'first-harness', 'parallel-swarm', 'subagents']
    .map(name => 'examples/' + name + '/eject.json'));
});
