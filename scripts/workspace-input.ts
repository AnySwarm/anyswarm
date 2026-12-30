import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const revision = '0d32f8a2ce13d1978dfca97e51751bbee61efe61';
export function workload(root: string) {
  const directory = resolve(root, 'input');
  mkdirSync(directory, { mode: 0o700 });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', timeout: 60000 });
  git('init', '--quiet');
  git('fetch', '--quiet', '--depth=1', '--no-tags', process.cwd(), revision);
  git('checkout', '-q', '--detach', revision);
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  const manifest = files.map(name => {
    const path = join(directory, name);
    return {
      name,
      mode: statSync(path).mode,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    };
  });
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  return { directory, files };
}
