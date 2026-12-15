import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdtemp, open, opendir, realpath, rm, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify, TextDecoder } from 'node:util';
import { assertFileManifest, completeDigest, fileSpool, isFileTreePath, isGitPath, stagedFiles, type SpoolFile } from '../core/files/core-file-seed.js';
import { checkFileSpace } from '../core/files/file-tree-stream.js';
import { MAX_COLLECTION_CHUNK_BYTES } from '../core/files/core-collection.js';
import { DEFAULT_FILE_POLICY, type ResolvedFilePolicy } from '../core/file-policy.js';

const git = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const maxPathBytes = 4095;
const maxPathDepth = 128;
// Darwin's sys/fcntl.h O_NOFOLLOW_ANY checks every path component during open.
// Linux opens children relative to the already validated /proc directory descriptor.
const darwin = process.platform === 'darwin';
const noLinks = darwin ? 0x20000000 : constants.O_NOFOLLOW;
const directoryFlags = constants.O_RDONLY | noLinks | constants.O_DIRECTORY;
const fileFlags = constants.O_RDONLY | noLinks | constants.O_NONBLOCK;

export function projectError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

export class ProjectPreflightError extends TypeError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function resolveHarnessInput(value: unknown, launchDirectory: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'cwd' && key !== 'prompt')) {
    throw projectError('INVALID_HARNESS_INPUT', 'Expected cwd and prompt');
  }
  const { cwd, prompt } = value as { cwd?: unknown; prompt?: unknown };
  if (typeof prompt !== 'string' || !prompt.trim() || !prompt.isWellFormed() ||
      (cwd !== undefined && (typeof cwd !== 'string' || !cwd || cwd.includes('\0') || !cwd.isWellFormed()))) {
    throw projectError('INVALID_HARNESS_INPUT', 'Expected a non-blank prompt and a valid directory path');
  }
  return Object.freeze({ cwd: resolve(launchDirectory, typeof cwd === 'string' ? cwd : '.'), prompt });
}

export function isInside(directory: string, path: string) {
  const offset = relative(directory, path);
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
}

function normalizedPath(path: string) {
  const parts = path.split('/');
  if (!isFileTreePath(path)) {
    throw projectError('PROJECT_PATH_INVALID', `Invalid relative project path ${JSON.stringify(path)}`);
  }
  if (parts.length > maxPathDepth) {
    throw projectError('PROJECT_PATH_LIMIT', `Project path exceeds the capture depth limit: ${JSON.stringify(path)}`);
  }
  return parts;
}

function decodePath(bytes: Buffer | string) {
  if (typeof bytes === 'string') return bytes;
  try {
    return utf8.decode(bytes);
  } catch {
    throw projectError('PROJECT_PATH_INVALID', 'A project path cannot be represented as UTF-8');
  }
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function sourceChanged(path: string) {
  return projectError('PROJECT_SOURCE_CHANGED', `Project source changed while capturing ${JSON.stringify(path)}`);
}

async function* directoryNames(directory: FileHandle, label: string, signal: AbortSignal) {
  if (!darwin) {
    // Node returns byte names for this option, which the opendir types omit.
    const listing = await opendir(`/proc/self/fd/${directory.fd}/.`, { encoding: 'buffer' as BufferEncoding });
    for await (const entry of listing) yield entry.name;
    return;
  }
  // Perl chdir on a filehandle uses fchdir. The helper opens "." relative to
  // that descriptor, so concurrent path changes cannot redirect enumeration.
  const listing = spawn('/usr/bin/perl', ['-e', String.raw`
    open(my $anchor, "<&=3") or exit 1;
    chdir($anchor) or exit 1;
    opendir(my $directory, ".") or exit 1;
    while (defined(my $name = readdir($directory))) {
      print $name, "\0" unless $name eq "." || $name eq "..";
    }
    closedir($directory) or exit 1;
  `], { stdio: ['ignore', 'pipe', 'ignore', directory.fd], env: { PATH: '/usr/bin:/bin' }, signal });
  const exit = new Promise<number | null>(resolveExit => {
    listing.once('error', () => resolveExit(null));
    listing.once('close', resolveExit);
  });
  try {
    let partial = Buffer.alloc(0);
    for await (const chunk of listing.stdout!) {
      signal.throwIfAborted();
      const data = partial.length ? Buffer.concat([partial, chunk]) : chunk;
      let offset = 0;
      for (let end = data.indexOf(0); end !== -1; end = data.indexOf(0, offset)) {
        yield data.subarray(offset, end);
        offset = end + 1;
      }
      partial = data.subarray(offset);
      if (partial.length > maxPathBytes) throw sourceChanged(label);
    }
    const status = await exit;
    signal.throwIfAborted();
    if (status !== 0 || partial.length) throw sourceChanged(label);
  } finally {
    if (listing.exitCode === null && listing.signalCode === null) listing.kill();
    await exit;
  }
}

async function gitFiles(cwd: string, signal: AbortSignal, maxEntries: number, trackedOnly: boolean) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const options = {
    cwd, signal, timeout: 10_000, env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'buffer' as const, maxBuffer: Math.min(64 * 1024 ** 2, (maxPathBytes + 128) * maxEntries),
  };
  let workTree: string;
  try {
    const { stdout } = await git('git', ['rev-parse', '--is-inside-work-tree'], options);
    workTree = String(stdout).trim();
  } catch (error) {
    signal.throwIfAborted();
    const { stderr, code } = error as { stderr?: Buffer; code?: string | number };
    if (code === 128 && String(stderr).includes('not a git repository')) return null;
    throw projectError('PROJECT_GIT_FAILED', 'Could not determine the Git project scope');
  }
  if (workTree !== 'true') throw projectError('INVALID_PROJECT_DIRECTORY', 'Git administration paths cannot be used as a project directory');
  let tracked: Buffer;
  let untracked: Buffer;
  try {
    [{ stdout: tracked }, { stdout: untracked }] = await Promise.all([
      git('git', ['ls-files', '--stage', '-z', '--', '.'], options),
      trackedOnly ? { stdout: Buffer.alloc(0) } : git('git', ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'], options),
    ]);
  } catch {
    signal.throwIfAborted();
    throw projectError('PROJECT_GIT_FAILED', 'Could not enumerate project files within the Git scope or listing limit');
  }
  const paths = new Map<string, { tracked: boolean; gitlink: boolean }>();
  for (const record of decodePath(tracked).split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const path = record.slice(tab + 1);
    paths.set(path, { tracked: true, gitlink: record.startsWith('160000 ') || paths.get(path)?.gitlink === true });
  }
  for (const path of decodePath(untracked).split('\0')) {
    if (path && !paths.has(path)) paths.set(path, { tracked: false, gitlink: false });
  }
  return paths;
}

export async function resolveProjectDirectory(cwd: string) {
  try {
    const path = await realpath(cwd);
    if (!path.split('/').includes('.git') && (await lstat(path)).isDirectory()) return path;
  } catch {
    // All inaccessible or invalid roots are startup errors.
  }
  throw projectError('INVALID_PROJECT_DIRECTORY', `Project directory is unavailable: ${JSON.stringify(cwd)}`);
}

export async function captureProject(cwd: string, outputDir: string, signal: AbortSignal, policy: ResolvedFilePolicy = DEFAULT_FILE_POLICY,
    trackedOnly = false) {
  const deadline = AbortSignal.timeout(policy.initial.timeoutMs);
  const bounded = AbortSignal.any([signal, deadline]);
  const directory = await mkdtemp(join(outputDir, '.initial-files-'));
  try {
    return await readProject(cwd, outputDir, directory, bounded, policy, trackedOnly);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    if (bounded.aborted && bounded.reason === deadline.reason) {
      throw projectError('PROJECT_FILE_LIMIT', 'Project capture exceeded its configured time limit');
    }
    if (['ENOSPC', 'EDQUOT', 'FILE_SPACE_INSUFFICIENT'].includes((error as NodeJS.ErrnoException)?.code ?? '')) {
      throw projectError('PROJECT_FILE_SPACE', 'Controller staging does not have enough free bytes or inodes for this project');
    }
    throw error;
  }
}

async function readProject(cwd: string, outputDir: string, spool: string, signal: AbortSignal, policy: ResolvedFilePolicy, trackedOnly: boolean) {
  if (darwin) {
    cwd = await resolveProjectDirectory(cwd);
    outputDir = await realpath(outputDir);
  }
  const excluded = isInside(cwd, outputDir) ? relative(cwd, outputDir) : null;
  const directoryPaths = new WeakMap<FileHandle, { path: string; stat: BigIntStats }>();
  async function accessPath(directory: FileHandle, name: string, label: string) {
    if (!darwin) return `/proc/self/fd/${directory.fd}/${name}`;
    const expected = directoryPaths.get(directory)!;
    const current = await lstat(expected.path, { bigint: true }).catch(() => { throw sourceChanged(label); });
    if (!sameFile(expected.stat, current)) throw sourceChanged(label);
    return join(expected.path, name);
  }
  const entries: SpoolFile[] = [];
  const budget = policy.initial;
  const buffer = Buffer.alloc(MAX_COLLECTION_CHUNK_BYTES);
  const skip = (path: string, tracked = false) => isGitPath(path) ||
    (!tracked && /^(?:node_modules|\.anyswarm-sdk|\.anyswarm-code-recovery-[A-Za-z0-9]{6})(?:\/|$)/.test(path)) ||
    (excluded !== null && (path === excluded || path.startsWith(excluded + '/')));
  let bytes = 0;
  let count = 0;
  let enumerated = 0;

  async function openChecked(path: string, before: BigIntStats, flags: number, label: string) {
    const handle = await open(path, flags).catch(() => { throw sourceChanged(label); });
    try {
      if (!sameFile(before, await handle.stat({ bigint: true }))) throw sourceChanged(label);
      if (darwin && before.isDirectory()) directoryPaths.set(handle, { path, stat: before });
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async function captureFile(parent: FileHandle, name: string, path: string, info: BigIntStats) {
    signal.throwIfAborted();
    if (!info.isFile() || info.nlink !== 1n) {
      throw projectError('PROJECT_FILE_UNSUPPORTED', `Project path is not a supported ordinary file: ${JSON.stringify(path)}`);
    }
    if (++count > budget.maxFiles || info.size > BigInt(budget.maxFileBytes) ||
        info.size > BigInt(Math.min(budget.maxBytes, policy.controllerSpoolBytes) - bytes)) {
      throw projectError('PROJECT_FILE_LIMIT', `Project exceeds the file count or byte limit at ${JSON.stringify(path)}`);
    }
    const location = await accessPath(parent, name, path);
    // Check the shared physical filesystem before each file; write failures
    // still take precedence if another process consumes that space meanwhile.
    await checkFileSpace(spool, Number(info.size), 1, 'Controller staging');
    const file = await openChecked(location, info, fileFlags, path);
    let destination: FileHandle | undefined;
    try {
      const filename = String(count);
      destination = await open(join(spool, filename), 'wx', 0o600);
      const sha256 = createHash('sha256');
      const expected = Number(info.size);
      let length = 0;
      while (length < expected) {
        signal.throwIfAborted();
        const part = await file.read(buffer, 0, Math.min(buffer.length, expected - length), length);
        if (part.bytesRead === 0) break;
        length += part.bytesRead;
        const bytes = buffer.subarray(0, part.bytesRead);
        await destination.writeFile(bytes);
        sha256.update(bytes);
      }
      if (length !== expected || !sameFile(info, await file.stat({ bigint: true })) ||
          !sameFile(info, await lstat(location, { bigint: true }).catch(() => { throw sourceChanged(path); }))) {
        throw sourceChanged(path);
      }
      const data = length <= 1024 ? buffer.subarray(0, length) : null;
      if (data && /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n(?:ext-[^\r\n]+\r?\n)*oid sha256:[0-9a-f]{64}\r?\nsize [0-9]+\r?\n?$/.test(data.toString('utf8'))) {
        throw projectError('PROJECT_LFS_POINTER', `Git LFS content is not present: ${JSON.stringify(path)}`);
      }
      entries.push({ path, bytes: length, sha256: sha256.digest('hex'), file: filename, mode: (info.mode & 0o111n) ? 0o755 : 0o644 });
      bytes += length;
    } finally {
      await destination?.close();
      await file.close();
    }
  }

  async function inDirectory(parent: FileHandle, name: string, path: string, info: BigIntStats,
    visit: (child: FileHandle) => Promise<void>) {
    if (!info.isDirectory()) {
      throw projectError('PROJECT_FILE_UNSUPPORTED', `Project ancestor is not a directory: ${JSON.stringify(path)}`);
    }
    const location = await accessPath(parent, name, path);
    const child = await openChecked(location, info, directoryFlags, path);
    try {
      await visit(child);
      if (!sameFile(info, await child.stat({ bigint: true })) ||
          !sameFile(info, await lstat(location, { bigint: true }).catch(() => { throw sourceChanged(path); }))) {
        throw sourceChanged(path);
      }
    } finally {
      await child.close();
    }
  }

  async function captureGitFile(parent: FileHandle, parts: string[], depth: number, tracked: boolean, gitlink: boolean) {
    signal.throwIfAborted();
    const name = parts[depth];
    const path = parts.slice(0, depth + 1).join('/');
    const location = await accessPath(parent, name, path);
    const info = await lstat(location, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT' && tracked) return null;
      if (error.code === 'ENOENT') throw sourceChanged(path);
      throw error;
    });
    if (!info) return;
    if (depth === parts.length - 1) {
      if (gitlink) throw projectError('PROJECT_GITLINK_UNSUPPORTED', `Git submodule is in the project scope: ${JSON.stringify(path)}`);
      await captureFile(parent, name, path, info);
    } else {
      await inDirectory(parent, name, path, info, child => captureGitFile(child, parts, depth + 1, tracked, gitlink));
    }
  }

  async function walk(directory: FileHandle, prefix = '') {
    for await (const entry of directoryNames(directory, prefix || '.', signal)) {
      signal.throwIfAborted();
      const name = decodePath(entry);
      const path = prefix + name;
      if (++enumerated > budget.maxEntries) {
        throw projectError('PROJECT_FILE_LIMIT', `Project exceeds the directory enumeration limit at ${JSON.stringify(path)}`);
      }
      if (skip(path)) continue;
      normalizedPath(path);
      const location = await accessPath(directory, name, path);
      const info = await lstat(location, { bigint: true }).catch(() => { throw sourceChanged(path); });
      if (info.isDirectory()) await inDirectory(directory, name, path, info, child => walk(child, path + '/'));
      else await captureFile(directory, name, path, info);
    }
  }

  signal.throwIfAborted();
  const before = await lstat(cwd, { bigint: true });
  const root = await openChecked(cwd, before, directoryFlags, '.');
  let selection: 'git-working-tree' | 'directory';
  try {
    const paths = await gitFiles(cwd, signal, budget.maxEntries, trackedOnly);
    if (trackedOnly && !paths) throw projectError('PROJECT_GIT_REQUIRED', 'A tracked snapshot requires a Git working tree');
    selection = paths ? 'git-working-tree' : 'directory';
    if (paths) {
      if (paths.size > budget.maxEntries) throw projectError('PROJECT_FILE_LIMIT', 'Project exceeds its Git enumeration limit');
      for (const [path, { tracked, gitlink }] of paths) {
        if (skip(path, tracked)) continue;
        if (path.endsWith('/')) {
          throw projectError('PROJECT_GITLINK_UNSUPPORTED', `Nested repository is in the project scope: ${JSON.stringify(path)}`);
        }
        await captureGitFile(root, normalizedPath(path), 0, tracked, gitlink);
      }
    } else {
      await walk(root);
    }
    if (!sameFile(before, await root.stat({ bigint: true })) ||
        !sameFile(before, await lstat(cwd, { bigint: true }).catch(() => { throw sourceChanged('.'); }))) {
      throw sourceChanged('.');
    }
  } finally {
    await root.close();
  }
  signal.throwIfAborted();
  assertFileManifest(entries, budget);
  const files = stagedFiles(spool, entries);
  const source = fileSpool(files)!;
  return Object.freeze({
    files,
    manifest: source.entries.map(({ file: _filename, ...entry }) => entry),
    digest: completeDigest(source.digest),
    selection, fileCount: count, bytes, excludedOutputDirectory: excluded,
  });
}
