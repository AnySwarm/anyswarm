import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export type Inbound = {
  id: string;
  thread: number;
  kind: 'issue' | 'pull';
  author: string;
  text: string;
};
export type Artifact = {
  base: string;
  files: Record<string, string>;
  patch: string;
  sha256: string;
  checks: string[];
  summary?: string;
  review?: string;
};
export type Delivery = {
  text: string;
  result: 'completed' | 'failed' | 'waiting';
  question?: string;
  artifact?: Artifact;
  branch?: string;
  branchConfirmed?: boolean;
  pull?: number;
  commit?: string;
  url?: string;
  comment?: string;
  originalComment?: string;
  replyVersion?: 'publication';
  checkpoint?: 'branch' | 'commit' | 'pull';
  publish?: 'queued' | 'sending' | 'confirmed' | 'approval' | 'rejected' | 'unknown';
  ownerApproved?: boolean;
  rejectionReason?: string;
  reply: 'queued' | 'sending' | 'confirmed' | 'unknown';
};
type State = 'queued' | 'working' | 'prepared' | 'unknown' | 'delivered' | 'failed' | 'stopped';
type Job = { id: string; thread: number; last?: Artifact; branch?: string; pull?: number; readPullFeedback?: boolean; commit?: string; question?: string };
type PriorTurn = { request: string; response?: string; result?: Delivery['result'] };
export type Entry = { job: Job; input: Inbound; state: State; delivery?: Delivery; problem?: string; history?: PriorTurn[] };
type Row = { seq: number; job: string; input: string; state: State; delivery: string | null; problem: string | null };
type JobRow = { id: string; thread: number; data: string };
type Admission = { id: string; job?: string; state: State | 'conflict' | 'unbound' | 'capacity'; duplicate?: boolean };

export const PERSONAL_SCHEMA_SQL = `
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, thread INTEGER UNIQUE NOT NULL, pull INTEGER UNIQUE, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, job TEXT NOT NULL, hash TEXT NOT NULL,
      input TEXT NOT NULL, state TEXT NOT NULL, delivery TEXT, problem TEXT
    );
    CREATE INDEX IF NOT EXISTS events_queue ON events (job, state, seq);
    CREATE TABLE IF NOT EXISTS conflicts (id TEXT PRIMARY KEY, detected TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, data TEXT NOT NULL);
  `;

export function openInbox(directory: string, readOnly = false) {
  const db = new DatabaseSync(join(directory, 'personal.sqlite'), { readOnly });
  db.exec('PRAGMA busy_timeout = 3000');
  if (!readOnly) db.exec(PERSONAL_SCHEMA_SQL);
  const event = db.prepare('SELECT * FROM events WHERE id = ?');
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?');
  const serial = (row: JobRow): Job => ({ id: row.id, thread: row.thread, ...JSON.parse(row.data) });
  const lookup = (id: string) => {
    const row = job.get(id) as JobRow | undefined;
    return row && serial(row);
  };
  const load = (row: Row): Entry => ({
    job: lookup(row.job)!, input: JSON.parse(row.input), state: row.state,
    ...(row.delivery && { delivery: JSON.parse(row.delivery) }),
    ...(row.problem && { problem: row.problem }),
  });
  const next = db.prepare(`SELECT q.* FROM events q WHERE q.state = 'queued' AND q.job NOT IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
    SELECT 1 FROM events p WHERE p.job = q.job AND
      (p.state IN ('working', 'prepared', 'unknown') OR (p.state = 'queued' AND p.seq < q.seq))
  ) ORDER BY q.seq LIMIT 1`);
  function change(id: string, from: State, to: State, delivery?: Delivery, problem?: string) {
    return db.prepare(`UPDATE events SET state = ?, delivery = coalesce(?, delivery), problem = ?
      WHERE id = ? AND state = ?`).run(to, delivery ? JSON.stringify(delivery) : null, problem ?? null, id, from).changes === 1;
  }
  function transaction<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function saveJob(value: Job) {
    const { id, thread: _thread, ...data } = value;
    db.prepare('UPDATE jobs SET pull = ?, data = ? WHERE id = ?').run(value.pull ?? null, JSON.stringify(data), id);
  }
  const latestArtifact = db.prepare(`SELECT * FROM events WHERE job = ? AND json_type(delivery, '$.artifact') = 'object'
    ORDER BY seq DESC LIMIT 1`);
  const busy = db.prepare(`SELECT 1 FROM events WHERE job = ? AND state IN ('working', 'prepared', 'unknown') LIMIT 1`);
  function queuePublication(entry: Entry, ownerApproved: boolean) {
    const delivery = entry.delivery!;
    const queued = {
      ...delivery, ownerApproved: ownerApproved || delivery.ownerApproved, originalComment: delivery.originalComment ?? delivery.comment, comment: undefined,
      checkpoint: undefined, publish: 'queued', reply: 'queued', replyVersion: 'publication',
    } as const;
    return change(entry.input.id, 'delivered', 'prepared', queued) ? queued : undefined;
  }
  return {
    topic(thread: number, kind: Inbound['kind']) {
      const row = db.prepare(kind === 'pull' ? 'SELECT * FROM jobs WHERE pull = ?' : 'SELECT * FROM jobs WHERE thread = ?')
        .get(thread) as JobRow | undefined;
      return row && serial(row);
    },
    resolveWork(selector: string | number) {
      if (typeof selector === 'number') return this.topic(selector, 'issue');
      if (/^#[1-9][0-9]{0,14}$/.test(selector)) return this.topic(Number(selector.slice(1)), 'issue');
      if (!/^[a-f0-9]{1,16}$/i.test(selector)) throw new Error('Use #<issue> or a work ID prefix.');
      const prefix = selector.toLowerCase();
      const exact = lookup(prefix);
      if (exact) return exact;
      const rows = db.prepare('SELECT * FROM jobs WHERE id GLOB ? LIMIT 2').all(prefix + '*') as JobRow[];
      if (rows.length > 1) throw new Error('Ambiguous work ID. Use a longer prefix from /jobs.');
      return rows[0] && serial(rows[0]);
    },
    accept(input: Inbound): Admission {
      const json = JSON.stringify(input);
      const hash = digest(JSON.stringify([input.thread, input.kind, input.author, input.text]));
      return transaction(() => {
        const previous = event.get(input.id) as (Row & { hash: string }) | undefined;
        if (previous) {
          if (previous.hash === hash) return { id: input.id, job: previous.job, state: previous.state, duplicate: true };
          db.prepare('INSERT OR IGNORE INTO conflicts VALUES (?, ?)').run(input.id, new Date().toISOString());
          return { id: input.id, job: previous.job, state: 'conflict' };
        }
        const bound = this.topic(input.thread, input.kind);
        if (!bound && input.kind === 'pull') return { id: input.id, state: 'unbound' };
        const count = db.prepare("SELECT count(*) AS n FROM events WHERE state IN ('queued','working','prepared','unknown')").get()!;
        if (Number(count.n) >= 128) return { id: input.id, state: 'capacity' };
        const id = bound?.id ?? digest(String(input.thread)).slice(0, 16);
        if (!bound) db.prepare("INSERT INTO jobs (id, thread, data) VALUES (?, ?, '{}')").run(id, input.thread);
        db.prepare("INSERT INTO events (id, job, hash, input, state) VALUES (?, ?, ?, ?, 'queued')").run(input.id, id, hash, json);
        return { id: input.id, job: id, state: 'queued' };
      });
    },
    claim(exclude: readonly string[] = []): Entry | undefined {
      return transaction(() => {
        const row = next.get(JSON.stringify(exclude)) as Row | undefined;
        if (!row) return;
        const entry = load(row);
        if (!change(entry.input.id, 'queued', 'working')) throw new Error('Could not claim the queued request');
        const history = (db.prepare(`SELECT seq, input, delivery FROM events WHERE seq IN (
          SELECT seq FROM (SELECT seq FROM events WHERE job = ? AND seq < ? AND state = 'delivered' ORDER BY seq DESC LIMIT 6)
          UNION
          SELECT min(seq) FROM events WHERE job = ? AND seq < ?
        ) ORDER BY seq`).all(entry.job.id, row.seq, entry.job.id, row.seq) as Pick<Row, 'seq' | 'input' | 'delivery'>[]).map((row, index) => {
          const previous = JSON.parse(row.input) as Inbound;
          const output = row.delivery ? JSON.parse(row.delivery) as Delivery : undefined;
          return { request: index === 0 ? previous.text : previous.text.slice(0, 1600), response: output?.text.slice(0, 1600), result: output?.result };
        });
        return { ...entry, state: 'working', history };
      });
    },
    recover() {
      transaction(() => {
        db.prepare("UPDATE events SET state = 'queued', problem = 'rebuilding_after_restart' WHERE state = 'working'").run();
        if (!this.get('githubPullReadVersion')) {
          db.prepare("UPDATE jobs SET data = json_set(data, '$.readPullFeedback', json('true')) WHERE pull IS NOT NULL").run();
          this.put('githubPullReadVersion', 1);
        }
      });
    },
    unreadPulls(after: number) {
      return (db.prepare(`SELECT pull FROM jobs WHERE json_extract(data, '$.readPullFeedback') = 1
        ORDER BY pull <= ?, pull LIMIT 4`).all(after) as { pull: number }[]).map(({ pull }) => pull);
    },
    finishPullRead(pull: number) {
      db.prepare("UPDATE jobs SET data = json_remove(data, '$.readPullFeedback') WHERE pull = ?").run(pull);
    },
    prepare(entry: Entry, delivery: Delivery) {
      return transaction(() => {
        if (!change(entry.input.id, 'working', 'prepared', delivery)) return false;
        const value = lookup(entry.job.id)!;
        value.question = delivery.question;
        if (delivery.artifact) value.last = delivery.artifact;
        saveJob(value);
        return true;
      });
    },
    resumeApproved() {
      return transaction(() => {
        const rows = db.prepare(`SELECT e.* FROM events e WHERE e.state = 'delivered' AND
          json_extract(e.delivery, '$.publish') = 'approval' AND NOT EXISTS (
            SELECT 1 FROM events newer WHERE newer.job = e.job AND newer.seq > e.seq AND
              json_type(newer.delivery, '$.artifact') = 'object'
          )`).all() as Row[];
        for (const row of rows) if (!busy.get(row.job)) queuePublication(load(row), false);
      });
    },
    decidePublication(work: string, approve: boolean, rejectionReason?: string, expectedEvent?: string) {
      return transaction(() => {
        const row = latestArtifact.get(work) as Row | undefined;
        if (!row || row.state !== 'delivered' || busy.get(work)) return;
        const entry = load(row);
        const delivery = entry.delivery!;
        if (delivery.publish !== 'approval' || (expectedEvent && expectedEvent !== entry.input.id)) return;
        if (approve) return queuePublication(entry, true);
        const rejected = { ...delivery, publish: 'rejected', rejectionReason } as const;
        if (!change(entry.input.id, 'delivered', 'delivered', rejected)) return;
        const prior = db.prepare(`SELECT delivery FROM events WHERE job = ? AND seq < ?
          AND json_extract(delivery, '$.publish') = 'confirmed' ORDER BY seq DESC LIMIT 1`).get(work, row.seq);
        entry.job.last = prior ? (JSON.parse(String(prior.delivery)) as Delivery).artifact : undefined;
        saveJob(entry.job);
        return rejected;
      });
    },
    decisions(limit = 8) {
      const waiting = db.prepare(`SELECT * FROM events e WHERE e.state IN ('prepared', 'delivered') AND e.seq = (
        SELECT max(seq) FROM events WHERE job = e.job AND delivery IS NOT NULL
      ) AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = e.job AND json_extract(j.data, '$.question') IS NOT NULL)
      ORDER BY seq DESC LIMIT ?`).all(limit) as Row[];
      const approvals = db.prepare(`SELECT * FROM events e WHERE e.state = 'delivered' AND json_extract(e.delivery, '$.publish') = 'approval'
        AND e.seq = (SELECT max(seq) FROM events WHERE job = e.job AND json_type(delivery, '$.artifact') = 'object')
        ORDER BY seq DESC LIMIT ?`).all(limit) as Row[];
      return [...waiting.map(load).filter(entry => Boolean(entry.delivery?.question) && !busy.get(entry.job.id))
        .map(entry => ({ kind: 'question' as const, entry })),
        ...approvals.map(load).filter(entry => !busy.get(entry.job.id)).map(entry => ({ kind: 'publication' as const, entry }))];
    },
    pending() {
      return (db.prepare("SELECT * FROM events WHERE state IN ('prepared','unknown') AND delivery IS NOT NULL ORDER BY seq LIMIT 128")
        .all() as Row[]).map(load);
    },
    setDelivery(entry: Entry, delivery: Delivery, state: State = 'prepared', problem?: string) {
      return transaction(() => {
        if (!change(entry.input.id, entry.state, state, delivery, problem)) return false;
        if (delivery.branchConfirmed || delivery.pull || delivery.commit) {
          const value = lookup(entry.job.id)!;
          if (delivery.branchConfirmed) value.branch = delivery.branch ?? value.branch;
          if (delivery.pull && delivery.pull !== value.pull) value.readPullFeedback = true;
          value.pull = delivery.pull ?? value.pull;
          value.commit = delivery.commit ?? value.commit;
          saveJob(value);
        }
        entry.state = state;
        entry.delivery = delivery;
        return true;
      });
    },
    work(id: string) {
      return lookup(id);
    },
    stop(id: string) {
      return transaction(() => {
        const value = lookup(id);
        if (!value) return 0;
        const waiting = Boolean(value.question);
        if (waiting) {
          value.question = undefined;
          saveJob(value);
        }
        const changed = db.prepare(`UPDATE events SET state = 'stopped', problem = 'owner_stopped'
          WHERE job = ? AND (state IN ('queued','working') OR
            (state = 'prepared' AND json_extract(delivery, '$.reply') = 'queued' AND
              coalesce(json_extract(delivery, '$.publish'), '') IN ('', 'queued', 'approval')))`).run(id).changes;
        return Number(changed) + Number(waiting);
      });
    },
    get<T>(key: string): T | undefined {
      const row = db.prepare('SELECT data FROM metadata WHERE key = ?').get(key);
      return row && JSON.parse(String(row.data)) as T;
    },
    put(key: string, data: unknown) {
      db.prepare('INSERT INTO metadata VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data').run(key, JSON.stringify(data));
    },
    status(limit = 64, work?: string | number) {
      const selected = work === undefined ? undefined : this.resolveWork(work)?.id;
      const filter = work === undefined ? null : selected ?? '';
      const events = (db.prepare(`SELECT * FROM events WHERE (? IS NULL OR job = ?) ORDER BY
        state IN ('working','prepared','unknown','queued') DESC, seq DESC LIMIT ?`).all(filter, filter, limit) as Row[]).map(load);
      const jobs = (db.prepare(`SELECT j.* FROM jobs j WHERE (? IS NULL OR j.id = ?) ORDER BY
        (json_extract(j.data, '$.question') IS NOT NULL OR EXISTS (
          SELECT 1 FROM events e WHERE e.job = j.id AND (e.state IN ('working','prepared','unknown','queued') OR
            (json_extract(e.delivery, '$.publish') = 'approval' AND e.seq = (
              SELECT max(seq) FROM events WHERE job = j.id AND json_type(delivery, '$.artifact') = 'object'
            )))
        )) DESC, j.rowid DESC LIMIT ?`).all(filter, filter, limit) as JobRow[]).map(row => {
        const item = serial(row);
        return { id: item.id, issue: item.thread, pull: item.pull, branch: item.branch, waiting: item.question,
          artifact: item.last && { patch: item.last.patch, sha256: item.last.sha256, checks: item.last.checks, summary: item.last.summary, review: item.last.review } };
      });
      return {
        jobs, events: events.map(({ job: item, input, state, delivery, problem }) => ({
          id: input.id, job: item.id, thread: input.thread, state, problem,
          result: delivery?.result, publish: delivery?.publish, reply: delivery?.reply, comment: delivery?.comment, originalComment: delivery?.originalComment, url: delivery?.url, rejectionReason: delivery?.rejectionReason,
        })),
        conflicts: db.prepare('SELECT id, detected FROM conflicts ORDER BY rowid DESC LIMIT 32').all(),
      };
    },
    close: () => db.close(),
  };
}

export type Inbox = ReturnType<typeof openInbox>;
