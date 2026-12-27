import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, mkdirSync, realpathSync, type BigIntStats } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ArtifactSink } from '../contracts/ports.js';
import { check } from '../core/supervisor/commands.js';
import { DirectoryStore, type DirectoryOptions } from './store.js';

export interface DirectoryArtifactOptions extends DirectoryOptions {
  /** Separate private directory with a canonical, existing parent. */
  output: string;
  /** Explicit required files relative to the stopped workspace. No globs or recursion. */
  paths: readonly string[];
  /** Aggregate raw bytes, before base64 encoding. At most 16 MiB. */
  maxBytes: number;
}

type Snapshot = {
  allocation: string;
  digest: string;
  size: number;
  bytes?: Buffer;
  publishing?: Promise<{ ref: string; digest: string }>;
};
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function privateEntry(entry: BigIntStats) {
  check(entry.uid === BigInt(process.getuid!()) && !(entry.mode & 0o077n));
}

function directory(path: string) {
  const entry = lstatSync(path, { bigint: true });
  privateEntry(entry);
  check(entry.isDirectory() && realpathSync(path) === path);
  return [entry.dev, entry.ino, entry.birthtimeNs].join('/');
}

// The caller has stopped the trusted writer. Bound the read itself and reject
// links, special files, substitutions and changes during the read.
async function readPrivate(path: string, remaining: number) {
  const before = lstatSync(path, { bigint: true });
  privateEntry(before);
  check(before.isFile() && before.nlink === 1n && realpathSync(path) === path);
  check(before.size <= BigInt(remaining), 'FULL');
  const sameFile = (entry: BigIntStats) => {
    check(entry.dev === before.dev && entry.ino === before.ino && entry.size === before.size &&
      entry.ctimeNs === before.ctimeNs && entry.mtimeNs === before.mtimeNs, 'CONFLICT');
  };
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    sameFile(await source.stat({ bigint: true }));
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await source.read(bytes, used, bytes.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    check(used === Number(before.size) && realpathSync(path) === path, 'CONFLICT');
    sameFile(lstatSync(path, { bigint: true }));
    return bytes.subarray(0, used);
  } finally {
    await source.close();
  }
}

/** Required artifacts for trusted Linux workspaces. Use on an ordinary, non-durable Host. */
export function directoryArtifacts(options: DirectoryArtifactOptions): ArtifactSink {
  const { maxBytes } = options;
  check(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 16 * 1024 * 1024, 'INVALID');
  check(Array.isArray(options.paths) && options.paths.length > 0 && options.paths.length <= 64, 'INVALID');
  const paths: string[] = [...options.paths].sort();
  check(new Set(paths).size === paths.length, 'INVALID');
  for (const path of paths) {
    check(typeof path === 'string' && path.isWellFormed() && Buffer.byteLength(path) <= 1024 &&
      !/[\\\0]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..'), 'INVALID');
  }

  const store = new DirectoryStore(options);
  check(typeof options.output === 'string' && !!options.output, 'INVALID');
  const output = resolve(options.output);
  check(!(output + '/').startsWith(store.root + '/') && !(store.root + '/').startsWith(output + '/'), 'INVALID');
  check(realpathSync(dirname(output)) === dirname(output));
  mkdirSync(output, { mode: 0o700, recursive: true });
  const identity = directory(output);
  const snapshots = new Map<string, Snapshot>();

  async function publish(snapshotId: string, snapshot: Snapshot) {
    check(directory(output) === identity, 'CONFLICT');
    const ref = snapshotId + '.json';
    const destination = join(output, ref);
    // Link a fully written private file into place without overwriting any previous publication.
    if (snapshot.bytes && !lstatSync(destination, { throwIfNoEntry: false })) {
      const staging = join(output, '.' + randomUUID());
      const file = await open(staging, 'wx', 0o600);
      try {
        try {
          await file.writeFile(snapshot.bytes);
          await file.sync();
        } finally {
          await file.close();
        }
        check(directory(output) === identity, 'CONFLICT');
        await link(staging, destination);
      } finally {
        await unlink(staging);
      }
    }
    const saved = await readPrivate(destination, snapshot.size);
    check(directory(output) === identity && hash(saved) === snapshot.digest, 'CONFLICT');
    snapshot.bytes = undefined;
    return { ref, digest: snapshot.digest };
  }

  return {
    async freeze(lease, req) {
      try {
        check(req.requestId.startsWith('freeze-'));
        const allocation = req.requestId.slice('freeze-'.length);
        const workspace = store.stoppedWorkspace(lease, allocation);
        const snapshotId = hash(JSON.stringify([lease.deployment, lease.resourceKey, lease.generation, allocation]));
        if (!snapshots.has(snapshotId)) {
          const files = [];
          let remaining = maxBytes;
          for (const path of paths) {
            let parent = workspace;
            for (const part of path.split('/').slice(0, -1)) {
              parent = join(parent, part);
              directory(parent);
            }
            const bytes = await readPrivate(join(workspace, path), remaining);
            remaining -= bytes.length;
            files.push({ path, base64: bytes.toString('base64') });
          }
          check(store.stoppedWorkspace(lease, allocation) === workspace, 'CONFLICT');
          const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, snapshotId, files }));
          const digest = hash(bytes);
          const prior = snapshots.get(snapshotId);
          if (prior) check(prior.digest === digest, 'CONFLICT');
          else snapshots.set(snapshotId, { allocation, digest, bytes, size: bytes.length });
        }
        return { snapshotId };
      } catch {
        return 'unknown';
      }
    },
    async publish(snapshotId, req) {
      const snapshot = snapshots.get(snapshotId);
      if (!snapshot || req.requestId !== 'publish-' + snapshot.allocation) return 'unknown';
      try {
        snapshot.publishing ??= publish(snapshotId, snapshot).finally(() => { snapshot.publishing = undefined; });
        return await snapshot.publishing;
      } catch {
        return 'unknown';
      }
    },
  };
}
