import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
export type InboxEvent = { id: string; kind: string; text: string; kickoff?: boolean; [key: string]: unknown };
/** A durable inbox owns delivery state separately from the native conversation.
 * Kickoff is the first prompt; a failed kickoff never consumes ordinary events. */
export class EventInbox {
  readonly #db: DatabaseSync;
  #first = true;
  readonly #started: number;
  constructor(
    path: string,
    readonly now: () => number = Date.now,
    readonly retryMs = 1000,
    readonly kickoffWaitMs = 300_000,
  ) {
    this.#started = now();
    this.#db = new DatabaseSync(path);
    this.#db.exec(
      'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,retry_at INTEGER NOT NULL DEFAULT 0)',
    );
  }
  push(event: InboxEvent) {
    this.#db
      .prepare("INSERT OR IGNORE INTO events(id,body,state)VALUES(?,?,'pending')")
      .run(event.id, JSON.stringify(event));
  }
  async deliver(
    receiver: (events: InboxEvent[]) => Promise<void>,
    kickoffExpired = this.now() >= this.#started + this.kickoffWaitMs,
  ) {
    const pending = this.#db
      .prepare("SELECT * FROM events WHERE state='pending' OR(state='failed' AND retry_at<=?) ORDER BY seq")
      .all(this.now());
    let batch = pending;
    if (this.#first) {
      const kickoff = pending.find((row) => (JSON.parse(String(row.body)) as InboxEvent).kickoff);
      if (kickoff) batch = [kickoff];
      else {
        const held = this.#db
          .prepare("SELECT body FROM events WHERE state='failed'")
          .all()
          .some((row) => (JSON.parse(String(row.body)) as InboxEvent).kickoff);
        if (held || !kickoffExpired) return false;
      }
    }
    if (!batch.length) return false;
    const update = this.#db.prepare('UPDATE events SET state=?,attempts=attempts+1,retry_at=? WHERE id=?');
    try {
      await receiver(batch.map((row) => JSON.parse(String(row.body)) as InboxEvent));
      for (const row of batch) update.run('sent', 0, String(row.id));
      this.#first = false;
      return true;
    } catch {
      for (const row of batch) update.run('failed', this.now() + this.retryMs, String(row.id));
      return false;
    }
  }
  states() {
    return this.#db
      .prepare('SELECT id AS event,state,attempts FROM events ORDER BY seq')
      .all()
      .map((row) => ({ event: String(row.event), state: String(row.state), attempts: Number(row.attempts) }));
  }
  acknowledge(ids: readonly string[]) {
    const update = this.#db.prepare(
      "UPDATE events SET state='sent',attempts=attempts+1 WHERE id=? AND state<>'sent'",
    );
    for (const id of ids) update.run(id);
  }
  history() {
    return this.#db
      .prepare('SELECT body,state,attempts FROM events ORDER BY seq')
      .all()
      .map((row) => ({
        event: JSON.parse(String(row.body)) as InboxEvent,
        state: String(row.state),
        attempts: Number(row.attempts),
      }));
  }
  close() {
    this.#db.close();
  }
}
export async function groupBatch(events: readonly InboxEvent[], directory: string, username: string) {
  const groups = events.filter((event) => ['post', 'group', 'post_edited', 'post_deleted'].includes(event.kind));
  if (groups.length <= 32) return { inline: [...events], path: undefined, mentions: 0 };
  const earlier = groups.slice(0, -32),
    ids = new Set(groups.slice(-32).map((e) => e.id));
  const digest = createHash('sha256')
      .update(groups.map((e) => e.id).join(','))
      .digest('hex')
      .slice(0, 16),
    path = join(directory, 'group-messages-' + digest + '.jsonl'),
    temporary = path + '.' + randomUUID() + '.tmp';
  await mkdir(directory, { recursive: true, mode: 0o755 });
  try {
    const file = await open(temporary, 'wx', 0o644);
    try {
      await file.writeFile(groups.map((e) => JSON.stringify({ ...e, message: e.text })).join('\n') + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const parent = await open(directory, 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  const handle = '@' + username.replace(/^@/, ''),
    escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mention = new RegExp('(?<![a-zA-Z0-9_.@-])' + escaped + '(?![a-zA-Z0-9_-]|\\.[a-zA-Z0-9_.-])', 'gi');
  const mentions = earlier.reduce((n, event) => n + (event.text.match(mention)?.length ?? 0), 0);
  return { inline: events.filter((e) => !groups.includes(e) || ids.has(e.id)), path, mentions };
}
