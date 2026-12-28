import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
const execute = promisify(execFile);
export interface CommandResult {
  exit: number;
  stdout: string;
  stderr: string;
}
const environment = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};
export async function command(
  cwd: string,
  binary: string,
  args: readonly string[],
  extra: Record<string, string> = {},
): Promise<CommandResult> {
  try {
    const result = await execute(binary, [...args], {
      cwd,
      env: { ...environment, ...extra },
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { exit: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const result = error as { code?: number | string; stdout?: string; stderr?: string };
    if (typeof result.code !== 'number') throw error;
    return { exit: result.code, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }
}
export async function git(cwd: string, ...args: string[]) {
  const result = await command(cwd, 'git', ['-c', 'protocol.file.allow=always', ...args]);
  if (result.exit) throw Error('Git ' + args[0] + ' failed: ' + result.stderr);
  return result.stdout.trim();
}
const safePath = (path: string) =>
  !!path &&
  !isAbsolute(path) &&
  path.split('/').every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git') &&
  !path.includes('\\') &&
  !path.includes('\0');
const quoted = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

/** Git is the only cross-member state. Each member owns a separate checkout;
 * plain mode intentionally imposes no semantic task naming or owner grammar. */
export class CompilerRepository {
  readonly remote: string;
  readonly clones = new Map<string, string>();
  readonly trace: { actor: string; args: readonly string[]; result: CommandResult }[] = [];
  private constructor(readonly root: string) {
    this.remote = join(root, 'remote.git');
  }
  static async create(
    root: string,
    members: readonly string[],
    seed: Record<string, string> = {
      'README.md': 'Collaborate through Git. Inspect current_tasks before claiming work.\n',
    },
  ) {
    const repo = new CompilerRepository(root);
    await mkdir(root, { recursive: true });
    await git(root, 'init', '--bare', '--initial-branch=main', repo.remote);
    await git(root, 'config', '--file', join(repo.remote, 'config'), 'receive.denyNonFastForwards', 'true');
    const seedPath = join(root, 'seed');
    await git(root, 'clone', repo.remote, seedPath);
    await git(seedPath, 'config', 'user.name', 'Compiler seed');
    await git(seedPath, 'config', 'user.email', 'seed@example.invalid');
    for (const [path, content] of Object.entries(seed)) {
      if (!safePath(path)) throw Error('Invalid seed path');
      await mkdir(dirname(join(seedPath, path)), { recursive: true });
      await writeFile(join(seedPath, path), content);
    }
    await git(seedPath, 'add', '.');
    await git(seedPath, 'commit', '--allow-empty', '-m', 'Initial shared task');
    await git(seedPath, 'push', 'origin', 'HEAD:main');
    for (const member of members) {
      if (!/^[A-Za-z0-9_-]+$/.test(member)) throw Error('Unsafe member name');
      const cwd = join(root, 'members', member);
      await mkdir(dirname(cwd), { recursive: true });
      await git(root, 'clone', repo.remote, cwd);
      await git(cwd, 'config', 'user.name', member);
      await git(cwd, 'config', 'user.email', member + '@example.invalid');
      repo.clones.set(member, cwd);
    }
    return repo;
  }
  cwd(actor: string) {
    const cwd = this.clones.get(actor);
    if (!cwd) throw Error('Unknown repository principal');
    return cwd;
  }
  async run(actor: string, ...args: string[]) {
    const result = await command(this.cwd(actor), 'git', ['-c', 'protocol.file.allow=always', ...args]);
    this.trace.push({ actor, args, result });
    return result;
  }
  async sync(actor: string) {
    await git(this.cwd(actor), 'fetch', 'origin', 'main');
    return this.run(actor, 'merge', '--no-edit', 'origin/main');
  }
  /** Only discard the losing *claim* commit, never uncommitted development work. */
  async resetClaim(actor: string) {
    await git(this.cwd(actor), 'fetch', 'origin', 'main');
    await git(this.cwd(actor), 'reset', '--hard', 'origin/main');
  }
  async write(actor: string, path: string, content: string) {
    if (!safePath(path)) throw Error('Unsafe project path');
    const target = join(this.cwd(actor), path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  async read(actor: string, path: string) {
    if (!safePath(path)) throw Error('Unsafe project path');
    try {
      return await readFile(join(this.cwd(actor), path), 'utf8');
    } catch (error) {
      if ((error as { code: string }).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  async commit(actor: string, message: string, paths: readonly string[] = ['.']) {
    await git(this.cwd(actor), 'add', '--', ...paths);
    return git(this.cwd(actor), 'commit', '-m', message);
  }
  async push(actor: string) {
    return this.run(actor, 'push', 'origin', 'HEAD:main');
  }
  async claim(actor: string, task: string, description: string) {
    if (!safePath(task) || task.includes('/')) throw Error('Task must be a file name');
    await this.write(actor, 'current_tasks/' + task, description);
    await this.commit(actor, 'Claim ' + task, ['current_tasks/' + task]);
    return this.push(actor);
  }
  async locks() {
    const files = await git(
      this.root,
      '--git-dir',
      this.remote,
      'ls-tree',
      '--name-only',
      'HEAD:current_tasks',
    ).catch((error) => {
      if (String(error).includes('Not a valid object name') || String(error).includes('not a valid object'))
        return '';
      throw error;
    });
    return files.split('\n').filter(Boolean).sort();
  }
  async paths() {
    return (await git(this.root, '--git-dir', this.remote, 'ls-tree', '-r', '--name-only', 'HEAD'))
      .split('\n')
      .filter(Boolean)
      .sort();
  }
  async head() {
    return git(this.root, '--git-dir', this.remote, 'rev-parse', 'HEAD');
  }
  async show(path: string) {
    return git(this.root, '--git-dir', this.remote, 'show', 'HEAD:' + path);
  }
  async clone(destination: string) {
    await git(this.root, 'clone', this.remote, destination);
    return destination;
  }

  /** The fixture barrier runs *inside* every first receive-pack. All contenders
   * reach the service before any may update the ref; ordinary Git CAS chooses
   * the winner. It does not preselect an owner or simulate a client rejection. */
  async receiveBarrier(participants: number) {
    const state = join(this.root, 'receive-barrier');
    await mkdir(state);
    const log = join(state, 'arrivals');
    await writeFile(log, '');
    const script = join(state, 'barrier.cjs');
    await writeFile(
      script,
      `const fs=require('node:fs');const path=require('node:path');const root=${JSON.stringify(state)};if(!fs.existsSync(path.join(root,'active')))process.exit(0);const input=fs.readFileSync(0,'utf8');fs.appendFileSync(path.join(root,'arrivals'),JSON.stringify({pid:process.pid,input})+'\\n');fs.writeFileSync(path.join(root,String(process.pid)),'');const deadline=Date.now()+20000;while(fs.readdirSync(root).filter(x=>/^\\d+$/.test(x)).length<${participants}){if(Date.now()>deadline){console.error('receive-pack barrier timed out');process.exit(1)}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10)}\n`,
    );
    const hook = join(this.remote, 'hooks', 'pre-receive');
    await writeFile(hook, '#!/bin/sh\nexec ' + quoted(process.execPath) + ' ' + quoted(script) + '\n');
    await chmod(hook, 0o700);
    await writeFile(join(state, 'active'), '');
    return {
      arrivals: async () => {
        const lines = (await readFile(log, 'utf8')).trim();
        return lines ? lines.split('\n').map((line) => JSON.parse(line)) : [];
      },
      close: async () => {
        await rm(join(state, 'active'), { force: true });
      },
    };
  }
}
