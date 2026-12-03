import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { validateManifest, verifySourceRevisions } from './docs-release.mjs';
import { prepareDocs } from './prepare-docs.mjs';
import markdownDocLinks from '../src/lib/markdown-doc-links.mjs';

function file(root, path, text) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'anyswarm-doc-channels-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Documentation test', '-c', 'user.email=docs-test@example.invalid', 'commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  file(root, '.gitignore', 'website/.generated/\n');
  file(root, 'package.json', JSON.stringify({ name: '@anyswarm/core', version: '0.5.1' }));
  for (const language of ['en', 'zh']) {
    file(root, 'docs/' + language + '/overview.md', 'Released guide\n');
    file(root, 'docs/' + language + '/old.md', 'Removed guide\n');
  }
  file(root, 'examples/first-harness/harness.ts', 'released example\n');
  const packageRevision = commit();
  for (const language of ['en', 'zh']) {
    file(root, 'docs/' + language + '/overview.md', 'Compatible correction\n');
    rmSync(join(root, 'docs', language, 'old.md'));
  }
  const docsRevision = commit();
  const manifest = { schemaVersion: 1, version: '0.5.1', packageRevision, docsRevision, corrections: [] };
  file(root, 'website/docs-release.json', JSON.stringify(manifest));
  file(root, 'package.json', JSON.stringify({ name: '@anyswarm/core', version: '0.6.0' }));
  for (const language of ['en', 'zh']) file(root, 'docs/' + language + '/overview.md', 'Unreleased guide\n');
  file(root, 'examples/first-harness/harness.ts', 'unreleased example\n');
  file(root, 'examples/first-harness/eject.json', JSON.stringify({ files: ['harness.ts', 'input/README.md'] }));
  file(root, 'examples/first-harness/input/README.md', 'unreleased input instructions\n');
  const nextRevision = commit();
  return { root, site: join(root, 'website'), manifest, nextRevision };
}

test('the manifest rejects moving refs, prereleases and correction path escapes', () => {
  const valid = { schemaVersion: 1, version: '0.5.1', packageRevision: 'a'.repeat(40), docsRevision: 'b'.repeat(40), corrections: [] };
  assert.equal(validateManifest(valid), valid);
  assert.throws(() => validateManifest({ ...valid, docsRevision: 'main' }), /immutable/);
  assert.throws(() => validateManifest({ ...valid, version: '0.6.0-next.1' }), /stable version/);
  assert.throws(() => validateManifest({ ...valid, corrections: ['../override.patch'] }), /corrections/);
});

test('preparation binds guides and examples independently and replaces prior snapshots', t => {
  const fixtureData = fixture(t);
  const { root, site, manifest, nextRevision } = fixtureData;
  const metadata = prepareDocs(fixtureData);
  assert.equal(metadata.next.revision, nextRevision);
  assert.equal(readFileSync(join(site, '.generated/stable/docs/en/overview.md'), 'utf8'), 'Compatible correction\n');
  assert.equal(readFileSync(join(site, '.generated/stable/examples/first-harness/harness.ts'), 'utf8'), 'released example\n');
  assert.equal(existsSync(join(site, '.generated/stable/docs/en/old.md')), false);
  file(site, '.generated/stable/docs/en/stale.md', 'stale from previous build');
  prepareDocs(fixtureData);
  assert.equal(existsSync(join(site, '.generated/stable/docs/en/stale.md')), false);
  assert.equal(readFileSync(join(root, 'docs/en/overview.md'), 'utf8'), 'Unreleased guide\n');
  assert.throws(() => verifySourceRevisions({ ...manifest, docsRevision: nextRevision }, root), /does not identify/);
  assert.throws(() => verifySourceRevisions({ ...manifest, packageRevision: 'f'.repeat(40) }, root), /git fetch --no-tags origin/);
});

test('compatible corrections are explicit, hashed and fail when stale', t => {
  const fixtureData = fixture(t);
  const { site, manifest } = fixtureData;
  manifest.corrections = ['docs-corrections/install.patch'];
  file(site, manifest.corrections[0],
    '--- a/docs/en/overview.md\n+++ b/docs/en/overview.md\n@@ -1 +1 @@\n-Compatible correction\n+Corrected installation\n');
  const metadata = prepareDocs(fixtureData);
  assert.match(metadata.stable.corrections[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(readFileSync(join(site, '.generated/stable/docs/en/overview.md'), 'utf8'), 'Corrected installation\n');
  file(site, manifest.corrections[0],
    '--- a/docs/en/overview.md\n+++ b/docs/en/overview.md\n@@ -1 +1 @@\n-Nonexistent source\n+Invalid correction\n');
  assert.throws(() => prepareDocs(fixtureData));
});

test('Markdown links preserve language, channel, released example identity and source revision', t => {
  const { root, site, manifest, nextRevision } = fixture(t);
  prepareDocs({ root, site, manifest });
  const stableRoot = join(site, '.generated/stable');
  const plugin = markdownDocLinks({
    base: '/anyswarm', repositoryRoot: root, stableRoot,
    stableVersion: manifest.version, stableRevision: manifest.packageRevision, nextRevision,
  });
  const rewrite = (channel, language, url) => {
    const node = { type: 'link', url };
    plugin.link(node, {
      fileURL: pathToFileURL(join(channel === 'stable' ? stableRoot : root, 'docs', language, 'overview.md')),
      setField: (target, field, value) => { target[field] = value; },
    });
    return node.url;
  };
  for (const channel of ['stable', 'next']) {
    const prefix = channel === 'next' ? 'next/' : '';
    const revision = channel === 'next' ? nextRevision : manifest.packageRevision;
    assert.equal(rewrite(channel, 'en', '../zh/overview.md#heading'), '/anyswarm/zh/docs/' + prefix + 'overview/#heading');
    assert.equal(rewrite(channel, 'zh', '../en/overview.md'), '/anyswarm/docs/' + prefix + 'overview/');
    assert.equal(rewrite(channel, 'en', '../../package.json'), 'https://github.com/AnySwarm/anyswarm/blob/' + revision + '/package.json');
    assert.equal(rewrite(channel, 'en', '../../examples/first-harness/harness.ts'),
      '/anyswarm/downloads/' + (channel === 'stable' ? 'stable/v0.5.1' : 'next') + '/first-harness/harness.ts');
    assert.equal(rewrite(channel, 'en', 'https://github.com/AnySwarm/anyswarm/blob/main/package.json'),
      'https://github.com/AnySwarm/anyswarm/blob/' + revision + '/package.json');
  }
  assert.equal(rewrite('stable', 'en', 'https://anyswarm.github.io/anyswarm/docs/next/overview/'), '/anyswarm/docs/next/overview/');
  assert.equal(rewrite('next', 'zh', 'https://anyswarm.github.io/anyswarm/zh/docs/overview/#heading'), '/anyswarm/zh/docs/overview/#heading');
  assert.equal(rewrite('next', 'en', '../../examples/first-harness/input/README.md'),
    '/anyswarm/downloads/next/first-harness/input/README.md');
  assert.throws(() => rewrite('stable', 'en', '../../examples/first-harness/input/README.md'), /no source file/);
  assert.throws(() => rewrite('stable', 'en', '../../missing.ts'), /no source file/);
  assert.throws(() => rewrite('stable', 'en', '../../../outside.md'), /leaves its source snapshot/);
});
