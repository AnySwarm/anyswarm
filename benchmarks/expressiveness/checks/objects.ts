import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sourceDigest } from '../checkpoint.js';
import { git, tree } from '../git/hook.js';
import type { Sample } from '../runner.js';
import { expect } from './types.js';

const oid = /^[a-f0-9]{40}$/;

/** Re-materialize trusted object IDs only. No checkout hooks, filters, attributes or candidate subprocess. */
export async function materialize(repository: string, revision: string, directory: string) {
  expect(oid.test(revision), 'Invalid Git revision');
  await mkdir(directory, { mode: 0o700 });
  for (const file of tree(repository, revision)) {
    const target = join(directory, file.path);
    await mkdir(dirname(target), { mode: 0o700, recursive: true });
    const bytes = execFileSync('git', ['--git-dir', repository, 'cat-file', 'blob', file.object], {
      maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    await writeFile(target, bytes, { flag: 'wx', mode: file.mode === '100755' ? 0o700 : 0o600 });
  }
}

/** Cross-check every accepted transition with the independent bare object store. */
export async function verifyObjects(sample: Sample, directory: string, temporary: string) {
  const proof = sample.git;
  expect(proof && oid.test(proof.initial) && oid.test(proof.final), 'Missing Git head');
  const repository = join(directory, 'git', 'team.git');
  expect(git(repository, 'rev-parse', 'refs/heads/main').trim() === proof.final, 'Late or replaced Git head');
  for (const event of proof.events) {
    if (!event.accepted || !['push', 'recover'].includes(event.kind)) continue;
    expect(event.before && event.after && oid.test(event.before) && oid.test(event.after) &&
      event.at >= sample.run.startedAt && event.at <= sample.run.startedAt + sample.run.durationMs, 'Commit outside work window');
    git(repository, 'merge-base', '--is-ancestor', event.before, event.after);
    const paths = git(repository, 'diff-tree', '--no-ext-diff', '--no-renames', '--name-only', '-z', '-r',
      event.before, event.after).split('\0').filter(Boolean);
    expect(isDeepStrictEqual(paths.sort(), event.paths?.slice().sort()), 'Path list differs from actual commit');
    for (const task of event.acquired ?? []) {
      expect(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(task) &&
        git(repository, 'show', event.after + ':current_tasks/' + task) === event.agent + '\n', 'Lock bytes differ from authenticated owner');
    }
  }
  const independent = join(temporary, 'final');
  await materialize(repository, proof.final, independent);
  expect(await sourceDigest(independent) === proof.digest, 'Exported tree differs from accepted Git objects');
}
