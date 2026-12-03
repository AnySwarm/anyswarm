import { constants, type BigIntStats } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, open, rename, rm, rmdir, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isGitTreePath, type FileEntry } from '@anyswarm/core';
import type { CodeChange } from './candidate.js';

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const anchored = (directory: FileHandle, name: string) => `/proc/self/fd/${directory.fd}/${name}`;
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const bytes = (entry: FileEntry) => Buffer.from(entry.data, entry.encoding);

class WorktreeConflict extends Error {
  constructor(readonly path: string) { super(`Worktree changed at ${JSON.stringify(path)}`); }
}

type ApplyResult = { status: 'applied'; paths: readonly string[]; recoveryDirectory?: string } |
  { status: 'conflict'; paths: readonly string[] } |
  { status: 'recovery-required'; paths: readonly string[]; recoveryDirectory: string; reason: string };

function sameInode(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function expectFile(target: string, path: string, expected: FileEntry | undefined) {
  const listed = await lstat(target, { bigint: true }).catch(error => {
    if (code(error) === 'ENOENT') return undefined;
    throw error;
  });
  if (!listed && !expected) return;
  if (!listed?.isFile() || listed.nlink !== 1n || !expected || listed.size !== BigInt(bytes(expected).length) ||
      ((listed.mode & 0o111n) !== 0n) !== (expected.mode === 0o755)) throw new WorktreeConflict(path);
  const handle = await open(target, fileFlags).catch(error => {
    if (code(error) === 'ENOENT' || code(error) === 'ELOOP') throw new WorktreeConflict(path);
    throw error;
  });
  try {
    const before = await handle.stat({ bigint: true });
    if (!sameInode(listed, before) || before.size !== listed.size || before.ctimeNs !== listed.ctimeNs) throw new WorktreeConflict(path);
    const wanted = bytes(expected);
    const actual = Buffer.alloc(wanted.length + 1);
    let offset = 0;
    while (offset < actual.length) {
      const { bytesRead } = await handle.read(actual, offset, actual.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (offset !== wanted.length || !actual.subarray(0, offset).equals(wanted) ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw new WorktreeConflict(path);
    return after;
  } finally { await handle.close(); }
}

async function inParent<T>(root: FileHandle, path: string, work: (target: string | undefined, parent: FileHandle) => Promise<T>,
  create?: Set<string>) {
  const parts = path.split('/');
  let directory = root;
  try {
    for (const [index, part] of parts.slice(0, -1).entries()) {
      const at = anchored(directory, part);
      if (create) {
        await mkdir(at).then(() => create.add(parts.slice(0, index + 1).join('/')), error => {
          if (code(error) !== 'EEXIST') throw error;
        });
      }
      const child = await open(at, directoryFlags).catch(error => {
        if (code(error) === 'ENOENT') return undefined;
        if (code(error) === 'ENOTDIR' || code(error) === 'ELOOP') throw new WorktreeConflict(path);
        throw error;
      });
      if (!child) return await work(undefined, directory);
      if (directory !== root) await directory.close();
      directory = child;
    }
    return await work(anchored(directory, parts.at(-1)!), directory);
  } finally { if (directory !== root) await directory.close(); }
}

function outputMode(after: FileEntry, original?: BigIntStats) {
  if (!original) return after.mode ?? 0o644;
  const mode = Number(original.mode) & 0o777;
  if ((mode & 0o111) !== 0) return after.mode === 0o755 ? mode : mode & ~0o111;
  return after.mode === 0o755 ? mode | 0o100 : mode;
}

/** Install only the prepared paths. Moving originals into staging lets us detect a concurrent replacement before publishing. */
export async function applyCodeChanges(cwd: string, outputDir: string, changes: readonly CodeChange[], signal?: AbortSignal): Promise<ApplyResult> {
  if (changes.some(change => !isGitTreePath(change.path) || change.path.startsWith('.anyswarm-code-recovery-') || (!change.before && !change.after)) ||
      new Set(changes.map(change => change.path)).size !== changes.length) throw new TypeError('Invalid Code write set');
  const root = await open(cwd, directoryFlags);
  let stage: string | undefined;
  let preserveStage = false;
  try {
    const conflicts: string[] = [];
    for (const change of changes) {
      signal?.throwIfAborted();
      await inParent(root, change.path, async target => {
        if (target) await expectFile(target, change.path, change.before);
        else if (change.before) throw new WorktreeConflict(change.path);
      }).catch(error => {
        if (!(error instanceof WorktreeConflict)) throw error;
        conflicts.push(error.path);
      });
    }
    if (conflicts.length) return { status: 'conflict', paths: conflicts };
    if (changes.length === 0) return { status: 'applied', paths: [] };

    stage = await mkdtemp(anchored(root, '.anyswarm-code-recovery-'));
    const created = new Set<string>();
    const journal: { change: CodeChange; parent: BigIntStats; backup?: string; published: boolean }[] = [];
    try {
      await writeFile(join(stage, 'paths.json'), JSON.stringify(changes.map(({ path, before }, index) => ({ path,
        original: before ? `original-${index}` : null }))) + '\n', { flag: 'wx', mode: 0o600 });
      for (const [index, change] of changes.entries()) {
        signal?.throwIfAborted();
        if (!sameInode(await root.stat({ bigint: true }), await lstat(cwd, { bigint: true }))) throw new WorktreeConflict(change.path);
        await inParent(root, change.path, async (target, parent) => {
          if (!target) throw new WorktreeConflict(change.path);
          const original = await expectFile(target, change.path, change.before);
          const item: typeof journal[number] = { change, parent: await parent.stat({ bigint: true }), published: false };
          journal.push(item);
          const incoming = join(stage!, `new-${index}`);
          if (change.after) {
            const mode = outputMode(change.after, original);
            await writeFile(incoming, bytes(change.after), { mode, flag: 'wx' });
            if (original) await chmod(incoming, mode);
          }
          if (original) {
            const backup = join(stage!, `original-${index}`);
            await rename(target, backup);
            item.backup = backup;
            const saved = await expectFile(backup, change.path, change.before);
            if (!saved || !sameInode(original, saved) || saved.mode !== original.mode) throw new WorktreeConflict(change.path);
          }
          if (change.after) {
            try { await link(incoming, target); }
            catch (error) { if (code(error) === 'EEXIST') throw new WorktreeConflict(change.path); throw error; }
            item.published = true;
            await unlink(incoming);
          }
        }, change.before ? undefined : created);
      }
      const paths = changes.map(change => change.path);
      if (!journal.some(item => item.backup)) return { status: 'applied', paths };
      // An existing writer can still hold the moved inode open. Keep that inode
      // recoverable rather than deleting later writes through the open handle.
      preserveStage = true;
      const name = basename(stage);
      const moved = await rename(stage, join(outputDir, name)).then(() => true, () => false);
      return { status: 'applied', paths, recoveryDirectory: join(moved ? outputDir : cwd, name) };
    } catch (error) {
      const unresolved: string[] = [];
      for (const [index, { change, parent, backup, published }] of journal.reverse().entries()) {
        if (!backup && !published) continue;
        try {
          await inParent(root, change.path, async (target, directory) => {
            if (!target || !sameInode(parent, await directory.stat({ bigint: true }))) throw new WorktreeConflict(change.path);
            if (published) {
              const undo = join(stage!, `undo-${index}`);
              await rename(target, undo);
              try { await expectFile(undo, change.path, change.after); }
              catch (conflict) {
                await link(undo, target);
                await unlink(undo);
                throw conflict;
              }
            }
            if (backup) await link(backup, target);
          });
        } catch { unresolved.push(change.path); }
      }
      for (const path of [...created].reverse()) {
        await inParent(root, path, async target => { if (target) await rmdir(target); }).catch(() => {});
      }
      if (unresolved.length) {
        preserveStage = true;
        return { status: 'recovery-required', paths: unresolved, recoveryDirectory: join(cwd, basename(stage)),
          reason: error instanceof WorktreeConflict ? error.message : code(error) ?? 'APPLICATION_FAILED' };
      }
      if (error instanceof WorktreeConflict) return { status: 'conflict', paths: [error.path] };
      throw error;
    }
  } finally {
    try { if (stage && !preserveStage) await rm(stage, { recursive: true, force: true }); }
    finally { await root.close(); }
  }
}
