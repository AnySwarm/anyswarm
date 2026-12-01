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

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.database = new DatabaseSync(path);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY,
        author_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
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
    return this.database.prepare('SELECT id, author_id AS authorId, text, created_at AS createdAt FROM entries ORDER BY id')
      .all() as unknown as BoardEntry[];
  }

  close(): void {
    this.database.close();
  }
}
