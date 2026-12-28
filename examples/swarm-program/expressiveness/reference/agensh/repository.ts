import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const exec = promisify(execFile);
export class GitWorkspace {
  constructor(
    readonly directory: string,
    readonly authorization?: string,
  ) {}
  async git(...args: string[]) {
    return (
      await exec('git', args, {
        cwd: this.directory,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: this.directory,
          ...(this.authorization
            ? {
                GIT_CONFIG_COUNT: '1',
                GIT_CONFIG_KEY_0: 'http.extraHeader',
                GIT_CONFIG_VALUE_0: 'Authorization: ' + this.authorization,
              }
            : {}),
        },
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024,
      })
    ).stdout.trim();
  }
  static async clone(url: string, directory: string, authorization?: string) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const workspace = new GitWorkspace(directory, authorization);
    await workspace.git('clone', url, '.');
    await workspace.git('config', 'user.name', 'Swarm member');
    await workspace.git('config', 'user.email', 'member@swarm.local');
    return workspace;
  }
  async commit(path: string, text: string, message: string) {
    await writeFile(join(this.directory, path), text);
    await this.git('add', '--', path);
    await this.git('commit', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }
  async freeze(destination: string) {
    const head = await this.git('rev-parse', 'refs/remotes/origin/main');
    await mkdir(destination, { recursive: true, mode: 0o700 });
    const archive = join(destination, 'submission.tar');
    await this.git('archive', '--format=tar', '--output=' + archive, head);
    return { head, archive };
  }
  async read(path: string, revision = 'HEAD') {
    return this.git('show', revision + ':' + path);
  }
}
