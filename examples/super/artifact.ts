import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { GitHub } from './github.js';
import { digest } from './inbox.js';
import type { WorkProject } from './coordinator.js';
import type { PersonalSettings } from './config.js';

const exec = promisify(execFile);

export function githubProject(directory: string, github: GitHub, settings: PersonalSettings): WorkProject {
  return {
    async baseline(entry, signal) {
      const base = entry.job.last?.base ?? (await github.head(signal)).sha;
      const files = Object.fromEntries(await Promise.all(settings.paths.map(async path =>
        [path, await github.file(path, base, signal)])));
      return { base, files };
    },
    async export(entry, baseline, files) {
      const root = join(directory, 'artifacts');
      await mkdir(root, { recursive: true, mode: 0o700 });
      const scratch = await mkdtemp(join(root, '.stage-'));
      const env = {
        PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      };
      const git = async (...args: string[]) => (await exec('git', ['-c', 'core.autocrlf=false', ...args],
        { cwd: scratch, env, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 })).stdout;
      async function write(tree: Record<string, string>) {
        for (const [path, text] of Object.entries(tree)) {
          const target = join(scratch, path);
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, text, { mode: 0o600 });
        }
      }
      try {
        await git('init', '-q');
        await write(baseline.files);
        await git('add', '--', ...settings.paths);
        await write(files);
        await git('diff', '--check');
        const diff = await git('diff', '--no-ext-diff', '--no-textconv', '--binary');
        const summary = (await git('diff', '--no-ext-diff', '--no-textconv', '--stat')).trim();
        const name = digest(entry.input.id).slice(0, 24) + '.patch';
        const patch = join(root, name);
        await writeFile(join(scratch, 'personal-output.patch'), diff, { mode: 0o600 });
        if (diff) await git('apply', '--cached', '--check', '--', 'personal-output.patch');
        await rename(join(scratch, 'personal-output.patch'), patch);
        return { base: baseline.base, files, patch, sha256: digest(diff), summary,
          checks: ['git diff --check: passed', ...(diff ? ['git apply --check against pinned base: passed'] : ['Patch is empty against pinned base.'])] };
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
  };
}
