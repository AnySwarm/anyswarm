import { execFile } from 'node:child_process';
import { completeFileTreeDigest, decodeFileTree, isGitTreePath, snapshotFileTree,
  type CompleteFileDigest, type FileBudget, type FileEntry, type FileTree } from '@anyswarm/core';

export interface CodeChange {
  readonly path: string;
  readonly before?: FileEntry;
  readonly after?: FileEntry;
}

type Candidate = { status: 'conflict'; paths: readonly string[] } | {
  status: 'ready'; files: FileTree; digest: CompleteFileDigest; changes: readonly CodeChange[];
};

function canonical(tree: FileTree, budget?: FileBudget) {
  return new Map(decodeFileTree(tree, budget).entries.map(({ path, bytes, mode }) => [path, Object.freeze({
    encoding: 'base64' as const, data: Buffer.from(bytes).toString('base64'), mode: mode as 0o644 | 0o755,
  })]));
}

function same(left: FileEntry | undefined, right: FileEntry | undefined) {
  return left?.mode === right?.mode && left?.data === right?.data;
}

export async function selectEditorFiles(cwd: string, baseline: FileTree, files: FileTree, git: boolean, signal: AbortSignal) {
  const added = Object.keys(files).filter(path => !Object.hasOwn(baseline, path));
  const excluded = new Set(added.filter(path => /^(?:node_modules|\.anyswarm-sdk|\.anyswarm-code-recovery-[A-Za-z0-9]{6})(?:\/|$)/.test(path)));
  const remaining = added.filter(path => !excluded.has(path));
  if (git && remaining.length) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const ignored = await new Promise<string>((resolve, reject) => {
      const process = execFile('git', ['check-ignore', '-z', '--stdin'], { cwd, env,
        signal, timeout: 10_000, maxBuffer: 64 * 1024 ** 2 }, (error, stdout) => {
        if (!error || error.code === 1) resolve(stdout);
        else reject(error);
      });
      process.stdin?.on('error', reject);
      process.stdin?.end(remaining.join('\0') + '\0');
    });
    for (const path of ignored.split('\0')) if (path) excluded.add(path);
  }
  return excluded.size ? Object.fromEntries(Object.entries(files).filter(([path]) => !excluded.has(path))) : files;
}

/** Integrate independent Worker proposals against the live host tree before verification and apply. */
export function prepareCodeCandidate(baseline: FileTree, current: FileTree, proposals: readonly FileTree[], budget?: FileBudget, candidateBudget = budget): Candidate {
  const base = canonical(baseline, budget);
  const host = canonical(current, budget);
  const edits = new Map<string, FileEntry | undefined>();
  const conflicts = new Set<string>();

  for (const proposal of proposals) {
    const worker = canonical(proposal, budget);
    for (const path of new Set([...base.keys(), ...worker.keys()])) {
      const previous = base.get(path);
      const after = worker.get(path);
      if (same(previous, after)) continue;
      const local = host.get(path);
      if (!isGitTreePath(path) || (!same(local, previous) && !same(local, after)) ||
          (edits.has(path) && !same(edits.get(path), after))) {
        conflicts.add(path);
      }
      edits.set(path, after);
    }
  }

  const files = new Map<string, FileEntry>(host);
  const changes: CodeChange[] = [];
  for (const path of [...edits.keys()].sort()) {
    const before = host.get(path);
    const after = edits.get(path);
    if (same(before, after)) continue;
    if (after) files.set(path, after);
    else files.delete(path);
    changes.push(Object.freeze({ path, before, after }));
  }

  for (const path of files.keys()) {
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      const parent = path.slice(0, slash);
      if (files.has(parent)) conflicts.add(parent);
    }
  }
  if (conflicts.size) return { status: 'conflict', paths: [...conflicts].sort() };

  const candidate = Object.freeze(Object.fromEntries(files));
  const { digest } = snapshotFileTree(candidate, candidateBudget);
  return { status: 'ready', digest: completeFileTreeDigest(digest), files: candidate, changes: Object.freeze(changes) };
}
