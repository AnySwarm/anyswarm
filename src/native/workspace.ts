import { execFile } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readlink, realpath, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { isInside } from '../harness/project-input.js';

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const { stdout } = await run('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', ...args,
  ], {
    cwd, encoding: 'buffer', timeout: 15_000, maxBuffer: 16 * 1024 ** 2,
    env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
  });
  return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
}

// No checkout or git add. Copy the working bytes, including unstaged edits, without
// running configured smudge/clean commands or putting uncommitted data in Git objects.
async function copyEntry(repo: string, tree: string, record: string) {
  const tracked = record[0] !== '?';
  if (tracked && !/^H \d{6} [0-9a-f]+ 0\t/.test(record)) {
    throw new Error('Worktree snapshots need a complete checkout without unresolved merges.');
  }
  const path = tracked ? record.slice(record.indexOf('\t') + 1) : record.slice(2);
  if (path.split('/').some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')) {
    throw new Error('Unsupported path or nested repository in worktree snapshot.');
  }
  if (record.startsWith('H 160000 ')) return; // Leave submodules uninitialized.
  const source = join(repo, path);
  const info = await lstat(source).catch(error => {
    if (tracked && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined; // Deleted in the working copy.
    throw error;
  });
  if (!info || (tracked && info.isDirectory())) return; // A replacement directory has its own listed entries.
  if (!info.isFile() || info.nlink !== 1) throw new Error('Worktree snapshots only support ordinary files: ' + JSON.stringify(path));

  // Darwin O_NOFOLLOW_ANY checks all components. On Linux check the opened file
  // descriptor to reject an ancestor replaced by a symlink during enumeration.
  const flags = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
  const file = await open(source, constants.O_RDONLY | flags | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (info.ino !== current.ino || info.dev !== current.dev ||
        (process.platform === 'linux' && await readlink('/proc/self/fd/' + file.fd) !== source)) {
      throw new Error('Source changed during worktree snapshot.');
    }
    const target = join(tree, path);
    await mkdir(dirname(target), { recursive: true });
    await pipeline(file.createReadStream({ autoClose: false }),
      createWriteStream(target, { flags: 'wx', mode: info.mode & 0o777 }));
    if ((await file.stat()).ctimeMs !== info.ctimeMs) throw new Error('Source changed during worktree snapshot.');
  } finally {
    await file.close();
  }
}

/** Register a detached candidate with a HEAD index. Only an incomplete setup is rolled back. */
export async function prepareWorkspace(root: string, destination: string): Promise<string> {
  if (!isAbsolute(destination)) throw new Error('The candidate path must be absolute.');
  const cwd = await realpath(root);
  const repo = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => '');
  if (!repo) throw new Error('The worktree option requires a Git working directory.');
  const top = await realpath(repo.replace(/\n$/, ''));
  const tree = join(await realpath(dirname(destination)), basename(destination));
  if (!isInside(top, cwd) || isInside(top, tree)) throw new Error('Use a worktree destination outside the source checkout.');
  const revision = await git(top, 'rev-parse', '--verify', 'HEAD').catch(() => '');
  if (!revision) throw new Error('The worktree option requires a Git commit.');
  const listing = await git(top, 'ls-files', '-tz', '--stage', '--others', '--exclude-standard');
  await mkdir(tree, { mode: 0o700 }); // Never replace or clean up a pre-existing path.
  let registered = false;
  try {
    await git(top, 'worktree', 'add', '--detach', '--no-checkout', '--', tree, revision.trim());
    registered = true;
    await git(tree, 'read-tree', 'HEAD');
    // Several members can be preparing in parallel. Bound file descriptors per member.
    for (const record of listing.split('\0')) {
      if (record) await copyEntry(top, tree, record);
    }
    const directory = join(tree, relative(top, cwd));
    await mkdir(directory, { recursive: true });
    return directory;
  } catch (error) {
    if (registered) await git(top, 'worktree', 'remove', '--force', '--', tree);
    else await rmdir(tree).catch(() => {});
    throw error;
  }
}

/** A bounded hint relative to HEAD, including changes that predate the run. */
export async function describeWorkspace(cwd: string): Promise<string[]> {
  try {
    // Even read-only status can invoke user-defined clean filters.
    const config = await git(cwd, 'config', '--null', '--name-only', '--list');
    const filters = config.split('\0').filter(key => /^filter\..+\.(process|clean|required)$/.test(key));
    const overrides = filters.flatMap(key => ['-c', key + (key.endsWith('.required') ? '=false' : '=')]);
    const status = await git(cwd, ...overrides, 'status', '--porcelain=v1', '-z', '--no-renames',
      '--untracked-files=all', '--ignore-submodules=all');
    return status.split('\0', 100).filter(Boolean).map(entry => entry.slice(3));
  } catch {
    return []; // Non-Git projects and oversized or unavailable status reports.
  }
}
