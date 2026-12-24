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
  const manifests = [...paths].filter(path => /^(?:examples|use-cases)\/[^/]+\/eject\.json$/.test(path));
  assert.deepEqual(manifests.sort(), [
    'examples/authoring/eject.json', 'examples/first-harness/eject.json', 'examples/parallel-swarm/eject.json',
    'use-cases/autoresearch/eject.json', 'use-cases/code/eject.json', 'use-cases/subagents/eject.json',
  ]);
  for (const app of ['autoresearch', 'code', 'lead-worker', 'peermesh', 'subagents', 'substrate', 'taskpool']) {
    for (const path of ['project.ts', 'README.md']) assert.ok(paths.has(`use-cases/${app}/${path}`));
    assert.ok(paths.has(`dist/use-cases/${app}/project.js`));
    assert.ok(!paths.has(`examples/${app}/project.ts`));
    assert.ok(!paths.has(`dist/examples/${app}/project.js`));
  }
  for (const path of paths) assert.ok(!path.startsWith('docs/designs/core-harness/'));
  assert.ok(!paths.has('docs/designs/dynamic-lead-worker.md'));
});
