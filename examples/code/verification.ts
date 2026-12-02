import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
  await mkdir(directory);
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
  status: 'passed' | 'failed' | 'timed-out' | 'cancelled' | 'unverified' | 'stale' | 'candidate-modified';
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

export async function verifyCodeCandidate(outputDir: string, candidate: { files: FileTree; digest: CompleteFileDigest },
  command: readonly string[] | undefined, timeoutMs: number, signal: AbortSignal, budget?: FileBudget): Promise<CodeVerification> {
  const evidence = { candidateDigest: candidate.digest, command: command ?? null, exitCode: null, terminatedBy: null, output: '' };
  if (!command) return { ...evidence, status: 'unverified' };

  const temp = await mkdtemp(join(outputDir, '.verify-'));
  try {
    const cwd = join(temp, 'project');
    await materialize(cwd, candidate.files, budget);
    await mkdir(join(temp, 'home'));
    signal.throwIfAborted();
    const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(temp, 'home'), TMPDIR: temp, CI: 'true', LC_ALL: 'C' } });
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
    const timer = setTimeout(() => { stop ??= 'timed-out'; kill(); }, timeoutMs);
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
