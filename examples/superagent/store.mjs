import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function openStore(path, { readOnly = false } = {}) {
  const db = new DatabaseSync(path, { readOnly });
  if (!readOnly) db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS inbox (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
      event TEXT NOT NULL, fingerprint TEXT NOT NULL, due INTEGER NOT NULL,
      status TEXT NOT NULL, route TEXT, result TEXT, reply TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, path TEXT NOT NULL, last_artifact TEXT
    );
    CREATE TABLE IF NOT EXISTS instances (
      id TEXT PRIMARY KEY, session TEXT NOT NULL, identity TEXT NOT NULL, receipt TEXT
    );
    CREATE TABLE IF NOT EXISTS shutdown (
      id INTEGER PRIMARY KEY CHECK (id = 1), receipt TEXT NOT NULL
    );
  `);
  const byId = db.prepare('SELECT * FROM inbox WHERE id = ?');
  const getSession = db.prepare('SELECT * FROM sessions WHERE id = ?');
  function transaction(write) {
    db.exec('BEGIN');
    try {
      write();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    submit(event) {
      const fingerprint = digest(JSON.stringify([event.session, event.path, event.text, event.due]));
      const existing = byId.get(event.id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Event ID conflict');
        return { id: event.id, status: existing.status, duplicate: true };
      }
      const pending = db.prepare(`SELECT count(*) AS n FROM inbox
        WHERE status NOT IN ('delivered', 'failed', 'acknowledged-unknown')`).get().n;
      if (pending >= 128) throw new Error('The daemon has 128 unfinished events. Check status before submitting more.');
      const path = event.path ?? '';
      const scope = getSession.get(event.session);
      if (scope && path !== scope.path) throw new Error('The session already has a different file scope');
      const status = event.due ? 'scheduled' : 'queued';
      transaction(() => {
        if (event.session !== '$inbox') {
          db.prepare('INSERT OR IGNORE INTO sessions (id, path) VALUES (?, ?)').run(event.session, path);
        }
        db.prepare('INSERT INTO inbox (id, session, event, fingerprint, due, status) VALUES (?, ?, ?, ?, ?, ?)')
          .run(event.id, event.session, JSON.stringify(event), fingerprint, event.due, status);
      });
      return { id: event.id, status };
    },
    next(now) {
      const row = db.prepare(`
        SELECT e.* FROM inbox e
        WHERE e.status IN ('queued', 'scheduled') AND e.due <= ? AND NOT EXISTS (
          SELECT 1 FROM inbox p WHERE p.session = e.session AND p.id <> e.id AND (
            p.status IN ('routing', 'ready', 'running', 'replying', 'drafting', 'sending', 'unknown')
            OR (p.status IN ('queued', 'scheduled') AND p.due <= ? AND p.seq < e.seq)
          )
        )
        ORDER BY e.seq LIMIT 1
      `).get(now, now);
      return row && decode(row);
    },
    move(id, from, status, { route, result, reply, assignment } = {}) {
      const json = value => value === undefined ? null : JSON.stringify(value);
      const update = db.prepare(`
        UPDATE inbox SET status = ?, route = coalesce(?, route),
                         result = coalesce(?, result), reply = coalesce(?, reply),
                         session = coalesce(?, session),
                         event = CASE WHEN ? IS NULL THEN event ELSE json_set(event, '$.path', ?) END
        WHERE id = ? AND status = ?
      `).run(status, json(route), json(result), json(reply), assignment?.session ?? null,
        assignment?.session ?? null, assignment?.path ?? null, id, from);
      if (update.changes !== 1) throw new Error(`Invalid transition for ${id} from ${from}`);
    },
    recover() {
      transaction(() => {
        db.prepare("UPDATE inbox SET status = 'unknown' WHERE status IN ('routing', 'running', 'drafting')").run();
        db.prepare("UPDATE instances SET receipt = ? WHERE receipt IS NULL")
          .run(JSON.stringify({ cleanup: 'pending', reason: 'previous host exited without a cleanup receipt' }));
      });
    },
    acknowledge(id) {
      const row = byId.get(id);
      if (row?.status !== 'unknown') throw new Error('Only an unknown event can be acknowledged');
      this.move(id, 'unknown', 'acknowledged-unknown', {
        result: { ...decode(row).result, outcome: 'unknown', acknowledged: true },
      });
    },
    ready() {
      return db.prepare(`
        SELECT r.* FROM inbox r WHERE r.status = 'ready' AND NOT EXISTS (
          SELECT 1 FROM inbox p WHERE p.session = r.session AND (
            p.status IN ('routing', 'running', 'replying', 'drafting', 'sending', 'unknown')
            OR (p.status = 'ready' AND p.seq < r.seq)
          )
        ) ORDER BY r.seq
      `).all().map(decode);
    },
    list(status) {
      return db.prepare('SELECT * FROM inbox WHERE status = ? ORDER BY seq').all(status).map(decode);
    },
    nextTimer(now) {
      return db.prepare("SELECT min(due) AS due FROM inbox WHERE status = 'scheduled' AND due > ?").get(now).due;
    },
    bind(session, instance) {
      db.prepare('INSERT INTO instances (id, session, identity) VALUES (?, ?, ?)')
        .run(instance.runtimeId, session, JSON.stringify(instance));
    },
    setAgent(runtimeId, agentId) {
      db.prepare("UPDATE instances SET identity = json_set(identity, '$.agentId', ?) WHERE id = ?")
        .run(agentId, runtimeId);
    },
    setReceipt(runtimeId, receipt) {
      db.prepare('UPDATE instances SET receipt = ? WHERE id = ?').run(JSON.stringify(receipt), runtimeId);
    },
    recordExecution(id, status, instance) {
      db.prepare("UPDATE inbox SET result = json_patch(coalesce(result, '{}'), ?) WHERE id = ? AND status = ?")
        .run(JSON.stringify(instance), id, status);
    },
    completeWork(event, result) {
      transaction(() => {
        this.move(event.id, 'running', 'replying', { result: { ...event.result, ...result } });
        if (result.artifact) db.prepare('UPDATE sessions SET last_artifact = ? WHERE id = ?')
          .run(JSON.stringify(result.artifact), event.session);
      });
    },
    sessions() {
      return db.prepare(`
        SELECT s.*, coalesce((
          SELECT json_extract(e.reply, '$.waitingForInput') FROM inbox e
          WHERE e.session = s.id AND e.status <> 'scheduled' ORDER BY e.seq DESC LIMIT 1
        ), 0) AS waiting FROM sessions s ORDER BY s.id
      `).all().map(decodeSession);
    },
    session(id) {
      const row = getSession.get(id);
      return row && decodeSession(row);
    },
    saveShutdown(receipt) {
      db.prepare('INSERT OR REPLACE INTO shutdown (id, receipt) VALUES (1, ?)').run(JSON.stringify(receipt));
    },
    status(id) {
      if (id !== undefined) {
        const row = byId.get(id);
        if (!row) throw new Error('Event not found');
        return decode(row);
      }
      return {
        events: db.prepare('SELECT * FROM (SELECT * FROM inbox ORDER BY seq DESC LIMIT 128) ORDER BY seq').all().map(decode),
        sessions: this.sessions(),
        instances: db.prepare('SELECT * FROM instances ORDER BY rowid').all().map(row => ({
          ...parse(row.identity), session: row.session, lifecycle: parse(row.receipt),
        })),
        lastShutdown: parse(db.prepare('SELECT receipt FROM shutdown').get()?.receipt),
      };
    },
    close() { db.close(); },
  };
}

function parse(value) {
  return value ? JSON.parse(value) : null;
}

function decode(row) {
  return {
    ...JSON.parse(row.event), session: row.session, status: row.status, route: parse(row.route),
    result: parse(row.result), reply: parse(row.reply),
  };
}

function decodeSession(row) {
  return {
    id: row.id, path: row.path, artifact: parse(row.last_artifact), waitingForInput: Boolean(row.waiting),
  };
}
