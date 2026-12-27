import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Agent, Json, Medium, MediumSpec, Report, RunRef, SpawnSpec, Topic } from '../../contracts/sdk.js';
import type { effectiveLimits } from '../../contracts/limits.js';
import type { Lease } from '../../contracts/ports.js';
import type { HostOptions, Profile } from '../../run/options.js';
import type { ScheduleCheckpoint } from '../activations/index.js';
import type { Bindings } from '../bindings/index.js';
import { check, failure, fingerprint } from '../supervisor/commands.js';

export const CHECKPOINT_SCHEMA_SQL =
  'CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), value TEXT NOT NULL, hash TEXT NOT NULL);';

export type Allocation = {
  ref: Agent;
  spec: SpawnSpec;
  operationId: string;
  local: boolean;
  deployment?: string;
  lease?: Lease;
  released?: boolean;
};

type Image = {
  format: 1;
  run: string;
  version: string;
  retention: number;
  epoch: number;
  limits: ReturnType<typeof effectiveLimits>;
  deadlineAt: number;
  members: Allocation[];
  mounts: { name: string; ref: Medium; spec: MediumSpec }[];
  bindings: ReturnType<Bindings['checkpoint']>;
  schedule?: ScheduleCheckpoint;
  finishOn?: Topic;
  decision?: { outcome: Report['outcome']; result: Json };
  report?: Report;
};

export function localOnly(profile: Profile) {
  return profile.provider.processLocal === true && profile.executor.processLocal === true;
}

// owner.sqlite is held in a write transaction for the entire active lifetime.
// The kernel releases the lock when the process exits. Commits use a separate
// database so the ownership lock is never dropped between checkpoints.
export class Journal {
  private readonly lock: DatabaseSync;
  private readonly db: DatabaseSync;
  readonly image: Image;
  private constructor(lock: DatabaseSync, db: DatabaseSync, image: Image) {
    this.lock = lock;
    this.db = db;
    this.image = image;
  }

  static acquire(directory: string, run: RunRef, options: HostOptions, limits?: ReturnType<typeof effectiveLimits>) {
    check(options.version && options.durable && options.directory, 'INVALID');
    const owner = join(directory, 'owner.sqlite');
    const path = join(directory, 'checkpoints.sqlite');
    if (!limits)
      check(existsSync(owner) && existsSync(path) && existsSync(join(directory, 'media.sqlite')), 'UNAVAILABLE');
    const lock = new DatabaseSync(owner);
    try {
      lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    } catch {
      lock.close();
      throw failure('CONFLICT');
    }
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(path);
      db.exec('PRAGMA synchronous=FULL');
      const retention = options.retention ?? 256;
      if (limits) {
        db.exec(CHECKPOINT_SCHEMA_SQL);
        const journal = new Journal(lock, db, {
          format: 1,
          run: run.id,
          version: options.version,
          retention,
          limits,
          deadlineAt: Date.now() + limits.deadlineMs,
          epoch: 1,
          members: [],
          mounts: [],
          bindings: [],
        });
        journal.persist();
        return journal;
      }
      const image = Journal.load(db, run);
      check(
        image.format === 1 &&
          image.run === run.id &&
          image.version === options.version &&
          image.retention === retention,
        'CONFLICT',
      );
      return new Journal(lock, db, image);
    } catch (error) {
      db?.close();
      lock.close();
      throw error;
    }
  }

  private static load(db: DatabaseSync, run: RunRef) {
    const row = db.prepare('SELECT value,hash FROM state WHERE id=1').get();
    check(row && typeof row.value === 'string' && fingerprint(row.value) === row.hash, 'CONFLICT');
    const image: Image = JSON.parse(row.value);
    check(image.format === 1 && image.run === run.id, 'CONFLICT');
    return image;
  }

  // Only the redacted operational summary can be projected onto a review.
  static review(directory: string, run: RunRef) {
    const path = join(directory, 'checkpoints.sqlite');
    if (!existsSync(path)) return;
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const { report, decision } = Journal.load(db, run);
      if (!report) return;
      check(report.runId === run.id && report.outcome === decision?.outcome, 'CONFLICT');
      const r = report.result;
      const result =
        r && typeof r === 'object' && 'changeId' in r && typeof r.changeId === 'string'
          ? { changeId: r.changeId }
          : null;
      return { ...report, result } as Report;
    } finally {
      db.close();
    }
  }

  persist() {
    const value = JSON.stringify(this.image);
    this.db.prepare('INSERT OR REPLACE INTO state VALUES(1,?,?)').run(value, fingerprint(value));
  }

  reserve(ref: Agent, spec: SpawnSpec, operationId: string, profile: Profile) {
    check(
      !profile.executor.nonRecoverable &&
        !profile.artifacts &&
        (localOnly(profile) || (profile.provider.stopWriters && profile.provider.deployment)),
      'UNSUPPORTED',
    );
    this.image.members.push({
      ref,
      spec: structuredClone(spec),
      operationId,
      local: localOnly(profile),
      deployment: profile.provider.deployment,
    });
    this.persist();
  }

  allocated(ref: Agent, lease: Lease) {
    const row = this.image.members.find(a => a.ref.id === ref.id)!;
    check(row.local || row.deployment === lease.deployment, 'CONFLICT');
    row.lease = lease;
    this.persist();
  }

  markReleased(ref: Agent) {
    if (!this.db.isOpen) return;
    this.image.members.find(a => a.ref.id === ref.id)!.released = true;
    this.persist();
  }

  get closed() {
    return !this.db.isOpen;
  }

  close() {
    try {
      if (this.db.isOpen) this.db.close();
    } finally {
      if (this.lock.isOpen) this.lock.close();
    }
  }
}
