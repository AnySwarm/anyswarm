import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { boundedFile, requireValue, safePath } from './common.js';

export type WorkspaceCost = 'prepare' | 'seed' | 'seedBytes' | 'checkout' | 'treeWalk';
export type WorkspaceMeter = (event: WorkspaceCost, amount: number) => void;
export type WorkspaceOptions =
  | { kind: 'borrowed'; directory: string; meter?: WorkspaceMeter }
  | {
      kind: 'managed';
      root: string;
      id?: string;
      seed?: { directory: string; files: readonly string[] };
      meter?: WorkspaceMeter;
    };

/** Trusted Host handle. The directory is intentionally absent from serialized configuration. */
export interface Workspace {
  readonly kind: 'managed' | 'borrowed';
  readonly id: string;
  readonly directory: string;
}
type Storage = { identity: string; control?: string; stamp?: string };
const prepared = new WeakMap<Workspace, Storage>();
const managedId = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function disjoint(a: string, b: string) {
  const inside = (x: string, y: string) => x === y || x.startsWith(join(y, '/'));
  requireValue(!inside(resolve(a), resolve(b)) && !inside(resolve(b), resolve(a)), 'DENIED');
}

export function directoryIdentity(path: string, owned = false) {
  requireValue(isAbsolute(path) && realpathSync(path) === path, 'DENIED');
  const stat = lstatSync(path, { bigint: true });
  requireValue(stat.isDirectory(), 'DENIED');
  if (owned) requireValue(stat.uid === BigInt(process.getuid!()) && !(stat.mode & 0o077n), 'DENIED');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

export function verifyWorkspace(project: Workspace) {
  const storage = prepared.get(project);
  requireValue(
    storage && directoryIdentity(project.directory, !!storage.control) === storage.identity,
    'CONFLICT',
  );
  if (storage.control) requireValue(directoryIdentity(storage.control, true) === storage.stamp, 'CONFLICT');
  return storage;
}

function handle(kind: Workspace['kind'], id: string, directory: string, storage: Storage) {
  const project = Object.freeze(
    Object.defineProperty({ kind, id }, 'directory', { value: directory }),
  ) as Workspace;
  prepared.set(project, storage);
  return project;
}

const privateName =
  /^(\.git|\.env(?:\..*)?|\.ssh|\.aws|\.config|\.docker|\.npmrc|\.netrc|\.gitconfig|\.git-credentials|\.gnupg|\.kube|\.codex|\.pi|\.claude|\.anyswarm|credentials(?:\..*)?|secrets?(?:\..*)?|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx))$/i;
function fingerprint(path: string) {
  requireValue(realpathSync(path) === path, 'DENIED');
  const s = lstatSync(path, { bigint: true });
  requireValue(s.isFile() && s.nlink === 1n, 'DENIED');
  return {
    key: [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size, s.mode].join('/'),
    size: Number(s.size),
    executable: !!(s.mode & 0o111n),
  };
}

async function importSeed(
  data: string,
  seed: { directory: string; files: readonly string[] },
  meter?: WorkspaceMeter,
) {
  const { directory, files } = seed;
  const origin = directoryIdentity(directory);
  requireValue(Array.isArray(files) && files.length <= 10000 && new Set(files).size === files.length);
  let remaining = 128 * 1024 * 1024;
  const manifest = files.map((file: string) => {
    safePath(file);
    requireValue(!file.includes('\\') && !file.split('/').some(part => privateName.test(part)), 'DENIED');
    const path = join(directory, file);
    const stat = fingerprint(path);
    remaining -= stat.size;
    requireValue(remaining >= 0 && stat.size <= 16 * 1024 * 1024, 'FULL');
    return { path, file, ...stat };
  });
  meter?.('seed', 1);
  for (const row of manifest) {
    const bytes = await boundedFile(directory, row.file, Math.max(1, row.size));
    const target = join(data, row.file);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, bytes, { flag: 'wx', mode: row.executable ? 0o700 : 0o600 });
    meter?.('seedBytes', bytes.length);
  }
  requireValue(
    directoryIdentity(directory) === origin && manifest.every(row => fingerprint(row.path).key === row.key),
    'CONFLICT',
  );
}

/** Prepare once outside planning. A supplied ID always means reopen, never create. */
export async function prepareWorkspace(options: WorkspaceOptions): Promise<Workspace> {
  options.meter?.('prepare', 1);
  if (options.kind === 'borrowed') {
    const identity = directoryIdentity(options.directory);
    // A user can open the managed data directory directly in a new Host.
    // Preserve the local-only selector, but join its original writer fence.
    const control = dirname(options.directory);
    const id = basename(control);
    if (
      basename(options.directory) === 'data' &&
      managedId.test(id) &&
      lstatSync(join(control, 'identity'), { throwIfNoEntry: false })
    ) {
      const managed = await prepareWorkspace({ kind: 'managed', root: dirname(control), id });
      return handle('borrowed', id, options.directory, verifyWorkspace(managed));
    }
    return handle('borrowed', randomUUID(), options.directory, { identity });
  }
  const { root, seed, meter } = options;
  requireValue(options.kind === 'managed' && isAbsolute(root) && resolve(root) === root);
  const id = options.id ?? randomUUID();
  requireValue(managedId.test(id));
  const control = join(root, id);
  const directory = join(control, 'data');
  if (options.id === undefined) {
    if (seed) disjoint(root, seed.directory);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    directoryIdentity(root, true);
    const stage = await mkdtemp(join(root, '.preparing-'));
    try {
      const data = join(stage, 'data');
      await mkdir(data, { mode: 0o700 });
      if (seed) await importSeed(data, seed, meter);
      await writeFile(
        join(stage, 'identity'),
        JSON.stringify({ id, identity: directoryIdentity(data, true) }),
        { flag: 'wx', mode: 0o600 },
      );
      await rename(stage, control);
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      throw error;
    }
  } else requireValue(!seed, 'CONFLICT');
  directoryIdentity(root, true);
  const stamp = directoryIdentity(control, true);
  const identity = directoryIdentity(directory, true);
  const file = join(control, 'identity');
  requireValue(
    lstatSync(file).isFile() && readFileSync(file, 'utf8') === JSON.stringify({ id, identity }),
    'CONFLICT',
  );
  return handle('managed', id, directory, { control, identity, stamp });
}
