import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const workspaceOps = ['status', 'diff', 'commit', 'sync', 'publish'] as const;
export type WorkspaceOp = (typeof workspaceOps)[number];
export type Edit = { files?: string[]; message?: string };

export async function git(root: string, ...args: string[]) {
  const { stdout } = await exec(
    'git',
    ['-C', root, '-c', 'core.hooksPath=/dev/null', '--literal-pathspecs', ...args],
    {
      timeout: 30_000,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0',
        GIT_MERGE_AUTOEDIT: 'no',
      },
    },
  );
  return stdout.trimEnd();
}

/** For trusted local working copies. Only a non-forced publish updates main.
 * Credentials and filesystem isolation remain deployment responsibilities. */
export class SharedMain {
  readonly directories = new Map<string, string>();
  readonly remote: string;
  private constructor(remote: string) {
    this.remote = remote;
  }

  static async create(parent: string, names: readonly string[]) {
    const remote = join(parent, 'team.git');
    const project = new SharedMain(remote);
    await mkdir(remote);
    await git(remote, 'init', '--bare', '--initial-branch=main');
    for (const name of names) {
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error('Invalid member name');
      const root = join(parent, name);
      await git(parent, 'clone', '--no-local', '--origin', 'team', remote, root);
      await git(root, 'config', 'user.name', name);
      await git(root, 'config', 'user.email', name + '@team.invalid');
      if (!project.directories.size) {
        await git(root, 'commit', '--allow-empty', '-m', 'Empty seed');
        await git(root, 'push', 'team', 'HEAD:main');
      }
      project.directories.set(name, root);
    }
    return project;
  }

  directory(name: string) {
    const dir = this.directories.get(name);
    if (!dir) throw Error('Unknown workspace');
    return dir;
  }

  tool(actor: string, op: WorkspaceOp, input: Edit = {}) {
    return workspaceTool((...args) => git(this.directory(actor), ...args), op, input);
  }
}

/** Pass a command runner scoped to the same checkout as the caller. */
export async function workspaceTool(
  local: (...args: string[]) => Promise<string>,
  op: WorkspaceOp,
  input: Edit = {},
) {
  async function syncMain() {
    const conflicts = (await local('diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);
    if (conflicts.length)
      return {
        ok: false,
        stage: 'conflict',
        files: conflicts,
        next: 'Resolve the conflicts by editing, test and commit them, then sync again.',
      } as const;
    const dirty = (await local('status', '--porcelain', '--untracked-files=no'))
      .trim()
      .split('\n')
      .filter(Boolean);
    if (dirty.length)
      return {
        ok: false,
        stage: 'uncommitted',
        files: dirty,
        next: 'Commit your checked changes before syncing. No files were changed.',
      } as const;
    try {
      await local('fetch', 'team', 'main');
    } catch {
      return { ok: false, stage: 'fetch', detail: 'Could not fetch team/main' } as const;
    }
    try {
      await local('merge', '--no-edit', '--no-overwrite-ignore', 'team/main');
    } catch (error) {
      return {
        ok: false,
        stage: 'merge',
        detail: String((error as { stdout?: string }).stdout ?? 'Merge failed'),
        next: 'Resolve the conflicts by editing, test and commit them, then sync again.',
      } as const;
    }
    return { ok: true, head: await local('rev-parse', 'HEAD') } as const;
  }

  switch (op) {
    case 'status':
      return {
        status: await local('status', '-sb'),
        log: await local('log', '--oneline', '--decorate', '-8'),
        shell_git: 'git <command> in the private checkout',
      };
    case 'diff': {
      const diff = await local('diff', 'HEAD');
      const untracked = await local('ls-files', '--others', '--exclude-standard');
      return {
        diff: diff.slice(0, 24_000),
        truncated: diff.length > 24_000,
        untracked: untracked ? untracked.split('\n') : [],
      };
    }
    case 'commit': {
      const { files, message } = input;
      if (
        !files?.length ||
        !message?.trim() ||
        files.some(
          (f) =>
            !f ||
            isAbsolute(f) ||
            f.split('/').some((piece) => !piece || ['.', '..', '.git'].includes(piece)),
        )
      )
        throw Error('Supply explicit files and a commit message');
      const merging = await local('rev-parse', '--verify', 'MERGE_HEAD').then(
        () => true,
        () => false,
      );
      await local('add', '--', ...files);
      await local('commit', '-m', message, ...(merging ? [] : ['--only', '--', ...files]));
      return { commit: await local('rev-parse', 'HEAD') };
    }
    case 'sync':
      return syncMain();
    case 'publish': {
      const sync = await syncMain();
      if (!sync.ok) return { ...sync, commits_pushed: 0 };
      const n = Number(await local('rev-list', '--count', 'team/main..HEAD'));
      if (!n) {
        const files = (await local('status', '--short')).split('\n').filter(Boolean);
        return {
          ok: false,
          head: sync.head,
          synced: true,
          stage: 'nothing_to_publish',
          commits_pushed: 0,
          detail: 'No new commits',
          next: 'Commit the files you intend to share.',
          files: files.slice(0, 100),
          truncated: files.length > 100,
          stray_git: [],
        };
      }
      try {
        await local('push', 'team', 'HEAD:main');
      } catch {
        return {
          ok: false,
          stage: 'push',
          detail: 'Check the remote before trying again.',
          commits_pushed: 0,
        };
      }
      return { ok: true, head: sync.head, commits_pushed: n };
    }
  }
}
