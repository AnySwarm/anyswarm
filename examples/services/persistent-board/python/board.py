"""Independent durable Board business implementation."""
import sqlite3
from datetime import datetime, timezone
from contextlib import contextmanager


class Board:
    def __init__(self, path):
        self.path = path
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, author_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL)")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA synchronous=FULL")
        try:
            with db:
                yield db
        finally:
            db.close()

    def publish(self, author_id, text):
        if not isinstance(author_id, str) or not author_id.strip() or not isinstance(text, str) or not text.strip() or len(text) > 10000:
            raise ValueError("Author and nonempty text of at most 10000 characters are required")
        created_at = datetime.now(timezone.utc).isoformat()
        with self.connect() as db:
            cursor = db.execute("INSERT INTO entries (author_id, text, created_at) VALUES (?, ?, ?)", (author_id, text, created_at))
            entry_id = cursor.lastrowid
        return dict(id=entry_id, authorId=author_id, text=text, createdAt=created_at)

    def list(self):
        with self.connect() as db:
            return [dict(row) for row in db.execute("SELECT id, author_id AS authorId, text, created_at AS createdAt FROM entries ORDER BY id")]
