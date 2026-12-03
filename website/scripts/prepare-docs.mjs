import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, readManifest, repositoryRoot, validateManifest, verifySourceRevisions, websiteRoot } from './docs-release.mjs';

function extract(root, revision, destination, paths = []) {
  const archive = git(['archive', '--format=tar', revision, ...paths], root, { encoding: 'buffer' });
  execFileSync('tar', ['-x', '-C', destination], { input: archive });
}

function slugs(root, language) {
  const base = join(root, 'docs', language);
  const found = readdirSync(base, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => relative(base, join(entry.parentPath, entry.name)).split(sep).join('/')
      .replace(/\.md$/, '').replace(/\/index$/, ''))
    .filter(slug => !slug.startsWith('blog/'))
    .sort();
  if (found.some(slug => slug === 'next' || slug.startsWith('next/'))) {
    throw new Error('The documentation slug next is reserved for the development channel.');
  }
  return found;
}

export function prepareDocs({ root = repositoryRoot, site = websiteRoot, manifest = readManifest(join(site, 'docs-release.json')) } = {}) {
  validateManifest(manifest);
  verifySourceRevisions(manifest, root);
  const generated = join(site, '.generated');
  mkdirSync(generated, { recursive: true });
  const staging = mkdtempSync(join(generated, 'stable-'));
  try {
    // Examples and implementation links always come from the released package.
    // Only the public guides may come from a separately reviewed compatible revision.
    extract(root, manifest.packageRevision, staging);
    for (const language of ['en', 'zh']) rmSync(join(staging, 'docs', language), { force: true, recursive: true });
    extract(root, manifest.docsRevision, staging, ['docs/en', 'docs/zh']);
    const corrections = manifest.corrections.map(path => {
      const patch = readFileSync(join(site, path));
      const text = patch.toString('utf8');
      const targets = [...text.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1]);
      const sources = [...text.matchAll(/^--- a\/(.+)$/gm)].map(match => match[1]);
      if (!targets.length || targets.length !== sources.length ||
          [...targets, ...sources].some(file => !/^docs\/(?:en|zh)\/[A-Za-z0-9_./-]+\.md$/.test(file) ||
            file.split('/').includes('..'))) {
        throw new Error('Correction patches may only update public Markdown guides: ' + path);
      }
      git(['apply', '--directory=' + relative(root, staging), '--check', '-'], root, { input: patch });
      git(['apply', '--directory=' + relative(root, staging), '-'], root, { input: patch });
      return { path, sha256: createHash('sha256').update(patch).digest('hex') };
    });
    const metadata = {
      stable: {
        version: manifest.version,
        packageRevision: manifest.packageRevision,
        docsRevision: manifest.docsRevision,
        corrections,
        slugs: { en: slugs(staging, 'en'), zh: slugs(staging, 'zh') },
      },
      next: {
        revision: git(['rev-parse', 'HEAD'], root).trim(),
        dirty: git(['status', '--porcelain', '--untracked-files=no'], root).trim() !== '',
        slugs: { en: slugs(root, 'en'), zh: slugs(root, 'zh') },
      },
    };
    for (const channel of ['stable', 'next']) {
      if (JSON.stringify(metadata[channel].slugs.en) !== JSON.stringify(metadata[channel].slugs.zh)) {
        throw new Error(channel + ' English and Chinese documentation routes differ.');
      }
    }
    // Always replace the snapshot. Deleted pages from an earlier build must not survive.
    rmSync(join(generated, 'stable'), { force: true, recursive: true });
    renameSync(staging, join(generated, 'stable'));
    writeFileSync(join(generated, 'docs.json'), JSON.stringify(metadata, null, 2) + '\n');
    return metadata;
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const metadata = prepareDocs();
  console.log('Prepared stable v' + metadata.stable.version + ' from ' + metadata.stable.docsRevision +
    ' and next from ' + metadata.next.revision + (metadata.next.dirty ? ' (working tree).' : '.'));
}
