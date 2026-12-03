import { execFile, spawn } from 'node:child_process';
import { constants, type BigIntStats } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, opendir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { decodeFileTree, type CompleteFileDigest, type FileBudget, type FileTree } from '@anyswarm/core';
import type { CodeChange } from './candidate.js';

const exec = promisify(execFile);

export function suggestedCheck(files: FileTree) {
  const entry = Object.hasOwn(files, 'package.json') ? files['package.json'] : undefined;
  if (entry) {
    try {
      const manifest = JSON.parse(Buffer.from(entry.data, entry.encoding).toString('utf8'));
      if (typeof manifest?.scripts?.test === 'string' && manifest.scripts.test.trim()) return ['npm', 'test'];
    } catch { /* An invalid manifest cannot select a command. */ }
  }
  for (const name of ['Makefile', 'makefile']) {
    const make = Object.hasOwn(files, name) ? files[name] : undefined;
    if (make && /^test\s*:/m.test(Buffer.from(make.data, make.encoding).toString('utf8'))) return ['make', 'test'];
  }
}

async function materialize(directory: string, files: FileTree, budget?: FileBudget) {
  await mkdir(directory, { recursive: true });
  for (const { path, bytes, mode } of decodeFileTree(files, budget).entries) {
    const file = join(directory, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { mode, flag: 'wx' });
  }
}

export async function writeCodeDiff(outputDir: string, turn: number, changes: readonly CodeChange[], budget?: FileBudget, observed = false) {
  if (!changes.length) return null;
  const temp = await mkdtemp(join(outputDir, '.diff-'));
  try {
    await materialize(join(temp, 'before'), Object.fromEntries(changes.flatMap(({ path, before }) => before ? [[path, before]] : [])), budget);
    await materialize(join(temp, 'after'), Object.fromEntries(changes.flatMap(({ path, after }) => after ? [[path, after]] : [])), budget);
    const diff = await exec('git', ['--no-pager', 'diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--binary', '--', 'before', 'after'], {
      cwd: temp, timeout: 15_000, maxBuffer: 64 * 1024 ** 2,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).then(({ stdout }) => stdout, error => {
      if (error.code === 1 && typeof error.stdout === 'string') return error.stdout;
      throw error;
    });
    const path = join(outputDir, `code-turn-${turn}${observed ? '-observed' : ''}.patch`);
    await writeFile(path, diff, { mode: 0o600, flag: 'wx' });
    return { path, preview: Buffer.from(diff).subarray(0, 12 * 1024).toString('utf8') };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export type CodeVerification = {
  status: 'passed' | 'failed' | 'timed-out' | 'cancelled' | 'unverified' | 'stale' | 'candidate-modified' | 'dependency-environment-unavailable';
  candidateDigest: CompleteFileDigest;
  command: readonly string[] | null;
  exitCode: number | null;
  terminatedBy: NodeJS.Signals | null;
  output: string;
};

async function unchangedCandidate(directory: string, files: FileTree, signal: AbortSignal, budget?: FileBudget) {
  const examined = new Set<string>();
  for (const { path, bytes, mode } of decodeFileTree(files, budget).entries) {
    signal.throwIfAborted();
    try {
      let location = directory;
      const parts = path.split('/');
      for (const part of parts.slice(0, -1)) {
        location = join(location, part);
        if (!examined.has(location) && !(await lstat(location)).isDirectory()) return false;
        examined.add(location);
      }
      const file = await open(join(location, parts.at(-1)!), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== bytes.length || ((stat.mode & 0o111) !== 0 ? 0o755 : 0o644) !== mode ||
            !(await file.readFile()).equals(bytes)) return false;
      } finally { await file.close(); }
    } catch { return false; }
  }
  return true;
}

class DependencyEnvironmentError extends Error {}

// Dependency copies have their own bounds because ignored installs are outside FileTree.
const dependencyLimits = { bytes: 256 * 1024 ** 2, entries: 50_000, ancestorDepth: 8 };

async function dependencyDirectories(projectDirectory: string, signal: AbortSignal) {
  const project = await realpath(projectDirectory);
  const directories = [project];
  let parent = dirname(project);
  for (let depth = 0; depth < dependencyLimits.ancestorDepth && parent !== dirname(parent); depth++) {
    signal.throwIfAborted();
    try {
      const manifest = JSON.parse(await readFile(join(parent, 'package.json'), 'utf8'));
      if (Array.isArray(manifest.workspaces) || Array.isArray(manifest.workspaces?.packages)) {
        directories.push(parent);
        break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    parent = dirname(parent);
  }
  return directories;
}

function dependencyIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function prepareDependencies(projectDirectory: string, temp: string, signal: AbortSignal) {
  const directories = await dependencyDirectories(projectDirectory, signal);
  const workspace = directories.at(-1)!;
  const mirror = join(temp, 'dependencies');
  const cwd = join(mirror, relative(workspace, directories[0]));
  let totalBytes = 0;
  let entries = 0;
  const inventory = new Map<string, string>();
  for (const directory of directories) {
    signal.throwIfAborted();
    const sourceRoot = join(directory, 'node_modules');
    const sourceStat = await lstat(sourceRoot, { bigint: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (!sourceStat) continue;
    if (!sourceStat.isDirectory()) throw new DependencyEnvironmentError('DEPENDENCIES_UNSUPPORTED: node_modules must be a directory');
    const targetRoot = join(mirror, relative(workspace, directory), 'node_modules');
    async function copy(path: string) {
      signal.throwIfAborted();
      if (++entries > dependencyLimits.entries) throw new DependencyEnvironmentError('DEPENDENCIES_TOO_LARGE: copy exceeds 50,000 entries');
      const source = join(sourceRoot, path);
      const target = join(targetRoot, path);
      const stat = await lstat(source, { bigint: true });
      inventory.set(source, dependencyIdentity(stat));
      if (stat.isDirectory()) {
        await mkdir(target, { recursive: true });
        for await (const entry of await opendir(source)) await copy(join(path, entry.name));
      } else if (stat.isFile()) {
        totalBytes += Number(stat.size);
        if (totalBytes > dependencyLimits.bytes) throw new DependencyEnvironmentError('DEPENDENCIES_TOO_LARGE: copy exceeds 256 MiB');
        await copyFile(source, target, constants.COPYFILE_FICLONE);
      } else if (stat.isSymbolicLink()) {
        const actual = await realpath(source);
        const local = relative(sourceRoot, actual);
        if (local === '..' || local.startsWith('../') || isAbsolute(local)) {
          throw new DependencyEnvironmentError('DEPENDENCIES_UNSUPPORTED: installed package link escapes node_modules');
        }
        await symlink(relative(dirname(target), join(targetRoot, local)), target);
      } else throw new DependencyEnvironmentError('DEPENDENCIES_UNSUPPORTED: install contains a special file');
    }
    await copy('');
  }
  const localModules = join(cwd, 'node_modules');
  if (directories.length > 1 && !(await lstat(localModules).catch(() => undefined))) {
    const hoisted = join(mirror, 'node_modules');
    if (await lstat(hoisted).catch(() => undefined)) {
      await mkdir(cwd, { recursive: true });
      await symlink(relative(cwd, hoisted), localModules);
    }
  }
  for (const [path, identity] of inventory) {
    signal.throwIfAborted();
    if (dependencyIdentity(await lstat(path, { bigint: true })) !== identity) {
      throw new DependencyEnvironmentError('DEPENDENCIES_CHANGED: installed dependencies changed during copying');
    }
  }
  return cwd;
}

export async function verifyCodeCandidate(outputDir: string, candidate: { files: FileTree; digest: CompleteFileDigest },
  command: readonly string[] | undefined, timeoutMs: number, signal: AbortSignal, budget?: FileBudget, projectDirectory?: string): Promise<CodeVerification> {
  const evidence = { candidateDigest: candidate.digest, command: command ?? null, exitCode: null, terminatedBy: null, output: '' };
  if (!command) return { ...evidence, status: 'unverified' };

  const temp = await mkdtemp(join(outputDir, '.verify-'));
  const started = performance.now();
  const preparation = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  try {
    let cwd = join(temp, 'project');
    if (projectDirectory && Object.hasOwn(candidate.files, 'package.json')) {
      try { cwd = await prepareDependencies(projectDirectory, temp, preparation); }
      catch (error) {
        if (signal.aborted) return { ...evidence, status: 'cancelled' };
        if (preparation.aborted) return { ...evidence, status: 'timed-out', output: 'Dependency environment preparation exceeded the check deadline' };
        return { ...evidence, status: 'dependency-environment-unavailable', output: error instanceof DependencyEnvironmentError
          ? error.message : 'DEPENDENCIES_UNAVAILABLE: installed dependencies could not be copied safely' };
      }
    }
    await mkdir(dirname(cwd), { recursive: true });
    await materialize(cwd, candidate.files, budget);
    await mkdir(join(temp, 'home'));
    signal.throwIfAborted();
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(temp, 'home'), TMPDIR: temp, CI: 'true', LC_ALL: 'C' };
    if (/^npm(?:\.cmd)?$/.test(basename(command[0])) && command.includes('test')) {
      try {
        await exec(command[0], ['ls', '--offline', '--depth=0', '--json'], { cwd, env, signal: preparation,
          timeout: Math.max(1, Math.ceil(timeoutMs - (performance.now() - started))), maxBuffer: 64 * 1024 });
      } catch (error) {
        if (signal.aborted) return { ...evidence, status: 'cancelled' };
        if (preparation.aborted) return { ...evidence, status: 'timed-out', output: 'Dependency environment validation exceeded the check deadline' };
        return { ...evidence, status: 'dependency-environment-unavailable', output: 'DEPENDENCIES_MISSING_OR_INVALID: npm test needs installed dependencies matching package.json. Prepare the project install and retry.\n' +
          String((error as { stderr?: string }).stderr ?? '').slice(-4096) };
      }
    }
    const remaining = timeoutMs - (performance.now() - started);
    if (remaining <= 0) return { ...evidence, status: 'timed-out' };
    const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    let output = Buffer.alloc(0);
    const consume = (data: Buffer) => { output = Buffer.concat([output, data]).subarray(-8192); };
    child.stdout.on('data', consume);
    child.stderr.on('data', consume);
    let stop: 'timed-out' | 'cancelled' | undefined;
    const kill = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    };
    const cancel = () => { stop ??= 'cancelled'; kill(); };
    const timer = setTimeout(() => { stop ??= 'timed-out'; kill(); }, remaining);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const verification = await new Promise<CodeVerification>(resolve => {
        child.once('error', (error: NodeJS.ErrnoException) => resolve({ ...evidence, status: stop ?? 'failed', output: error.code ?? 'CHECK_SPAWN_FAILED' }));
        child.once('exit', kill);
        child.once('close', (exitCode, terminatedBy) => resolve({ ...evidence, status: stop ?? (exitCode === 0 ? 'passed' : 'failed'),
          exitCode, terminatedBy, output: output.toString('utf8') }));
        if (signal.aborted) cancel();
      });
      if (verification.status === 'passed' && (!await unchangedCandidate(cwd, candidate.files, signal, budget))) {
        return { ...verification, status: 'candidate-modified' };
      }
      return verification;
    } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
  } finally { await rm(temp, { recursive: true, force: true }); }
}
