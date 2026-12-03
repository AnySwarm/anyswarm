import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repositoryRoot = resolve(websiteRoot, '..');
export const manifestPath = resolve(websiteRoot, 'docs-release.json');

export function validateManifest(value) {
  if (!value || value.schemaVersion !== 1 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value.version)) {
    throw new Error('docs-release.json requires schemaVersion 1 and a stable version.');
  }
  for (const field of ['packageRevision', 'docsRevision']) {
    if (!/^[a-f0-9]{40}$/.test(value[field])) {
      throw new Error('docs-release.json ' + field + ' must be a full immutable Git commit.');
    }
  }
  if (!Array.isArray(value.corrections) || value.corrections.some(path =>
    typeof path !== 'string' || !/^docs-corrections\/[A-Za-z0-9._-]+\.patch$/.test(path))) {
    throw new Error('Documentation corrections must name tracked docs-corrections/*.patch files.');
  }
  if (new Set(value.corrections).size !== value.corrections.length) {
    throw new Error('Documentation correction paths must be unique.');
  }
  return value;
}

export function readManifest(path = manifestPath) {
  return validateManifest(JSON.parse(readFileSync(path, 'utf8')));
}

export function git(args, root = repositoryRoot, options = {}) {
  return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 ** 2, ...options,
  });
}

export function verifySourceRevisions(manifest, root = repositoryRoot) {
  for (const revision of new Set([manifest.packageRevision, manifest.docsRevision])) {
    let source;
    try {
      git(['cat-file', '-e', revision + '^{commit}'], root, { stdio: ['ignore', 'pipe', 'pipe'] });
      source = JSON.parse(git(['show', revision + ':package.json'], root));
    } catch {
      throw new Error('Missing documentation source ' + revision +
        '. In a shallow clone run: git fetch --no-tags origin ' + revision);
    }
    if (source.name !== '@anyswarm/core' || source.version !== manifest.version) {
      throw new Error('Documentation source ' + revision + ' does not identify @anyswarm/core@' + manifest.version + '.');
    }
  }
}
