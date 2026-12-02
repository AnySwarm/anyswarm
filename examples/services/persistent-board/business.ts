import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface BoardEntry {
  id: number;
  authorId: string;
  text: string;
  createdAt: string;
}

/** Independent business library. Each returned publish has committed to SQLite. */
export class Board {
  private readonly database: DatabaseSync;

  constructor(path: string, { create = true }: { create?: boolean } = {}) {
    mkdirSync(dirname(path), { recursive: true });
    this.database = new DatabaseSync(path);
    try {
      const version = this.database.prepare('PRAGMA user_version').get()?.user_version;
      if (version !== 1 && (!create || version !== 0)) {
        throw new Error('Board storage format is unavailable or incompatible');
      }
      if (!create) {
        this.list();
        return;
      }
      this.database.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS entries (
          id INTEGER PRIMARY KEY,
          author_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        PRAGMA user_version = 1;
      `);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  publish(authorId: string, text: string): BoardEntry {
    if (!authorId?.trim() || !text?.trim() || text.length > 10000) {
      throw Object.assign(new Error('Author and nonempty text of at most 10000 characters are required'), { code: 'INVALID_ENTRY' });
    }
    const createdAt = new Date().toISOString();
    const receipt = this.database.prepare('INSERT INTO entries (author_id, text, created_at) VALUES (?, ?, ?)')
      .run(authorId, text, createdAt);
    return { id: Number(receipt.lastInsertRowid), authorId, text, createdAt };
  }

  list(): BoardEntry[] {
    const rows = this.database.prepare('SELECT id, author_id AS authorId, text, created_at AS createdAt FROM entries ORDER BY id')
      .all();
    return rows.map(row => ({ id: Number(row.id), authorId: String(row.authorId), text: String(row.text), createdAt: String(row.createdAt) }));
  }

  observation() {
    const recent = this.database.prepare(
      'SELECT id, created_at AS createdAt, (SELECT COUNT(*) FROM entries) AS count FROM entries ORDER BY id DESC LIMIT 20',
    ).all();
    return {
      count: Number(recent[0]?.count ?? 0),
      entries: recent.map(row => ({ id: Number(row.id), createdAt: String(row.createdAt) })),
    };
  }

  close(): void {
    this.database.close();
  }
}
