import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Lease, Provider } from '../contracts/ports.js';
import type { Agent } from '../contracts/sdk.js';
import { check } from '../core/supervisor/commands.js';

/** @internal */
export const DIRECTORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS deployment (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leases (
  owner TEXT PRIMARY KEY, allocation TEXT NOT NULL, resource TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,
  state TEXT NOT NULL, stamp TEXT, session TEXT, writer TEXT
);
`;

type Row = {
  owner: string;
  allocation: string;
  resource: string;
  generation: number;
  state: 'creating' | 'active' | 'deleting' | 'released';
  stamp: string | null;
  session: string | null;
  writer: string | null;
};

function owner(a: Agent) {
  check(a.kind === 'agent' && !!a.id && !!a.run && Number.isSafeInteger(a.generation) && a.generation > 0, 'INVALID');
  return JSON.stringify([a.run, a.id, a.generation]);
}

function stamp(path: string): string | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return;
  check(stat.isDirectory() && stat.uid === BigInt(process.getuid!()) && !(stat.mode & 0o077n), 'DENIED');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

/** @internal The supervisor requires Linux child adoption and identity-bound signals. */
export function requireDirectoryHost() {
  check(process.platform === 'linux' && !!process.getuid, 'UNSUPPORTED');
}

/** @internal */
export function isLeafHost() {
  return process.platform === 'darwin' && !!process.getuid?.() && process.getuid() === process.geteuid?.();
}

export interface DirectoryOptions {
  /** Application-owned private root on local storage. Existing roots must have mode 0700. */
  root: string;
}

export interface DirectoryProvider extends Provider {
  readonly deployment: string;
  /** A recovery operator must already have established exclusive ownership of the Run. */
  stopWriters(a: Agent, lease: Lease): Promise<'stopped' | 'unknown'>;
  /** Private workspace for this lease, for a trusted host or an artifact sink only. */
  workspace(lease: Lease): string;
  /** @internal A verified deleting lease can only resume release. */
  deleting?(lease: Lease): boolean;
}

/** @internal Each update takes the local SQLite writer lock. No lock spans provider or executor I/O. */
export class DirectoryStore {
  readonly root: string;
  readonly path: string;
  readonly deployment: string;
  private readonly identity: string;

  private readonly provider: string;

  constructor({ root }: DirectoryOptions, leaf = false) {
    if (leaf) check(isLeafHost(), 'UNSUPPORTED');
    else requireDirectoryHost();
    this.provider = leaf ? 'darwin-leaf-v1' : 'linux-directory-v1';
    check(typeof root === 'string' && root.length > 0, 'INVALID');
    this.root = resolve(root);
    mkdirSync(this.root, { mode: 0o700, recursive: true });
    check(realpathSync(this.root) === this.root, 'DENIED');
    this.identity = stamp(this.root)!;
    this.path = join(this.root, leaf ? 'leaf.sqlite' : 'leases.sqlite');
    this.deployment = this.withStore(db => {
      db.exec(DIRECTORY_SCHEMA_SQL);
      db.prepare('INSERT OR IGNORE INTO deployment VALUES(1, ?)').run(randomUUID());
      return String(db.prepare('SELECT name FROM deployment WHERE id=1').get()!.name);
    }, true);
  }

  private withStore<T>(body: (db: DatabaseSync) => T, initial = false): T {
    check(stamp(this.root) === this.identity, 'CONFLICT');
    const info = lstatSync(this.path, { throwIfNoEntry: false });
    check(info ? info.isFile() && info.nlink === 1 : initial, 'CONFLICT');
    const db = new DatabaseSync(this.path);
    try {
      db.exec('PRAGMA busy_timeout=500; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      if (!initial) check(db.prepare('SELECT name FROM deployment WHERE id=1').get()?.name === this.deployment, 'CONFLICT');
      const value = body(db);
      db.exec('COMMIT');
      return value;
    } finally {
      db.close(); // an uncommitted write is rolled back
    }
  }

  private key(lease: Lease, db: DatabaseSync): Row {
    check(lease.provider === this.provider && lease.deployment === this.deployment, 'CONFLICT');
    const row = db.prepare('SELECT * FROM leases WHERE resource=?').get(lease.resourceKey) as Row | undefined;
    check(row && row.generation === lease.generation, 'CONFLICT');
    return row;
  }

  private directory(row: Row): string {
    check(/^[a-f0-9-]{36}$/.test(row.resource), 'INVALID');
    return join(this.root, row.resource);
  }

  private lease(row: Row): Lease {
    return { provider: this.provider, deployment: this.deployment, resourceKey: row.resource, generation: row.generation };
  }

  private live(row: Row) {
    const path = this.directory(row);
    check(row.state === 'active' && !!row.stamp && stamp(path) === row.stamp, 'CONFLICT');
    return path;
  }

  allocate(a: Agent, request: string) {
    const key = owner(a);
    check(!!request, 'INVALID');
    this.withStore(db => {
      db.prepare(`INSERT INTO leases(owner, allocation, resource, generation, state)
        VALUES(?, ?, ?, ?, 'creating') ON CONFLICT(owner) DO NOTHING`).run(key, request, randomUUID(), a.generation);
    });
    return this.withStore(db => {
      const row = db.prepare('SELECT * FROM leases WHERE owner=?').get(key) as Row;
      check(row.allocation === request, 'CONFLICT');
      if (row.state === 'creating') {
        const path = this.directory(row);
        mkdirSync(path, { mode: 0o700 });
        db.prepare("UPDATE leases SET stamp=?, state='active' WHERE resource=?").run(stamp(path)!, row.resource);
      } else this.live(row);
      return this.lease(row);
    });
  }

  find(a: Agent, request: string) {
    return this.withStore(db => {
      const row = db.prepare('SELECT * FROM leases WHERE owner=?').get(owner(a)) as Row | undefined;
      if (!row) return [];
      check(row.allocation === request, 'CONFLICT');
      if (row.state === 'released') return [];
      check(row.state !== 'creating', 'UNKNOWN');
      if (row.state === 'active') this.live(row);
      return [this.lease(row)];
    });
  }

  deleting(lease: Lease) {
    return this.withStore(db => this.key(lease, db).state === 'deleting');
  }

  workspace(lease: Lease) {
    return this.withStore(db => this.live(this.key(lease, db)));
  }

  stoppedWorkspace(lease: Lease, allocation: string) {
    return this.withStore(db => {
      const row = this.key(lease, db);
      check(row.allocation === allocation && !row.session && !row.writer, 'CONFLICT');
      return this.live(row);
    });
  }

  open(a: Agent, lease: Lease) {
    return this.withStore(db => {
      const row = this.key(lease, db);
      this.live(row);
      check(row.owner === owner(a) && !row.session && !row.writer, 'CONFLICT');
      const id = randomUUID();
      db.prepare('UPDATE leases SET session=? WHERE resource=?').run(id, row.resource);
      return id;
    });
  }

  reserve(lease: Lease, session: string, writer: string) {
    return this.withStore(db => {
      const row = this.key(lease, db);
      const path = this.live(row);
      check(row.session === session && !row.writer, 'CONFLICT');
      db.prepare('UPDATE leases SET writer=? WHERE resource=?').run(writer, row.resource);
      return path;
    });
  }

  // Once a supervisor has a PID only its post-waitpid transaction may clear the writer.
  cancelUnstarted(lease: Lease, session: string, writer: string) {
    this.withStore(db => {
      const row = this.key(lease, db);
      check(row.session === session && row.writer === writer, 'CONFLICT');
      db.prepare('UPDATE leases SET writer=NULL WHERE resource=?').run(row.resource);
    });
  }

  finished(lease: Lease, session: string) {
    return this.withStore(db => {
      const row = this.key(lease, db);
      return row.session === session && row.writer === null;
    });
  }

  stop(a: Agent, lease: Lease, session?: string) {
    this.withStore(db => {
      const row = this.key(lease, db);
      check(row.owner === owner(a) && !row.writer && (!session || row.session === session), 'CONFLICT');
      db.prepare('UPDATE leases SET session=NULL WHERE resource=?').run(row.resource);
    });
  }

  async release(lease: Lease) {
    const deleting = this.withStore(db => {
      const row = this.key(lease, db);
      check(!row.session && !row.writer && row.state !== 'creating', 'CONFLICT');
      if (row.state === 'active') {
        this.live(row);
        db.prepare("UPDATE leases SET state='deleting' WHERE resource=?").run(row.resource);
      }
      if (row.state === 'released') return;
      return { path: this.directory(row), stamp: row.stamp };
    });
    if (!deleting) return;
    // A large workspace must not hold the registry lock while the filesystem is busy.
    const actual = stamp(deleting.path);
    if (actual !== undefined) {
      check(actual === deleting.stamp, 'CONFLICT');
      await rm(deleting.path, { recursive: true, force: true });
    }
    this.withStore(db => {
      const row = this.key(lease, db);
      if (row.state === 'released') return;
      check(row.state === 'deleting' && !row.writer && !row.session &&
        row.stamp === deleting.stamp && stamp(deleting.path) === undefined, 'CONFLICT');
      db.prepare("UPDATE leases SET state='released' WHERE resource=?").run(row.resource);
    });
  }
}

export function directoryProvider(options: DirectoryOptions): DirectoryProvider {
  return providerFor(new DirectoryStore(options));
}

/** @internal */
export function providerFor(store: DirectoryStore): DirectoryProvider {
  return {
    deployment: store.deployment,
    capabilities: [],
    async allocate(agent, request, signal) {
      signal.throwIfAborted();
      return store.allocate(agent, request.requestId);
    },
    async find(agent, request) {
      try {
        return store.find(agent, request.requestId);
      } catch {
        return 'unknown';
      }
    },
    workspace: lease => store.workspace(lease),
    deleting: lease => store.deleting(lease),
    async stopWriters(agent, lease) {
      try {
        store.stop(agent, lease);
        return 'stopped';
      } catch {
        return 'unknown';
      }
    },
    async release(lease) {
      try {
        await store.release(lease);
        return 'released';
      } catch {
        return 'unknown';
      }
    },
  };
}
