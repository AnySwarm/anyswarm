import { DatabaseSync } from 'node:sqlite';
import type { AttachedMedium } from '@anyswarm/core/adapters';
import type { Json } from '@anyswarm/core/build';

export const noteTypes = [
  'FACT',
  'OBSERVED',
  'FAIL',
  'CLAIM',
  'PATCH_SUMMARY',
  'SUGGESTION',
  'ONBOARD',
  'RETIRE',
] as const;
export type NoteType = (typeof noteTypes)[number];
export type NoteInput = {
  type: string;
  content: string;
  delegation?: string;
  ttlMs?: number;
  turn?: string;
  detail?: string;
};
export type Note = {
  id: number;
  thread_id: string;
  type: NoteType;
  content: string;
  delegation_id: string | null;
  at: number;
  expires: number | null;
  detail: string;
  verified: boolean;
  invalidated?: string;
  failures: number;
  firstAt: number;
};
export type BoardMember = { author: string; turn: string; viewer?: string };
const words = (text: string) => text.trim().replace(/\s+/g, ' ');
const extract = (content: string, field: string) =>
  content
    .split('|')
    .map((x) => x.trim())
    .find((x) => x.toLowerCase().startsWith(field.toLowerCase() + '='))
    ?.slice(field.length + 1)
    .trim();
const none = new Set(['(none)', 'none', '-', '—']);
const placeholders = [
  'tbd',
  'pending',
  'not verified',
  'unverified',
  'should work',
  'should pass',
  'looks right',
  'looks correct',
  'seems to work',
  'to be verified',
  'will verify',
  'n/a',
];
export function historyMatcher(expression: string): (content: string) => boolean {
  if (!expression.trim()) return () => true;
  const tokens: Array<{ text: string; term: boolean }> = [];
  let word = '',
    escaped = false;
  const flush = () => {
    if (word.trim()) tokens.push({ text: word.trim().toLowerCase(), term: true });
    word = '';
  };
  for (const char of expression) {
    if (escaped) {
      word += char;
      escaped = false;
    } else if (char === '\\') escaped = true;
    else if ('()&|'.includes(char)) {
      flush();
      tokens.push({ text: char, term: false });
    } else word += char;
  }
  if (escaped) throw Error('Malformed Board query');
  flush();
  let at = 0;
  type Predicate = (content: string) => boolean;
  const atom = (): Predicate => {
    const token = tokens[at++];
    if (!token) throw Error('Malformed Board query');
    if (token.term) return (content) => content.includes(token.text);
    if (token.text !== '(') throw Error('Malformed Board query');
    const result = or();
    if (tokens[at++]?.text !== ')') throw Error('Malformed Board query');
    return result;
  };
  const and = (): Predicate => {
    let result = atom();
    while (tokens[at]?.text === '&' && !tokens[at].term) {
      at++;
      const left = result,
        right = atom();
      result = (content) => left(content) && right(content);
    }
    return result;
  };
  const or = (): Predicate => {
    let result = and();
    while (tokens[at]?.text === '|' && !tokens[at].term) {
      at++;
      const left = result,
        right = and();
      result = (content) => left(content) || right(content);
    }
    return result;
  };
  const match = or();
  if (at !== tokens.length) throw Error('Malformed Board query');
  return (content) => match(content.toLowerCase());
}
export function normalizeNote(input: NoteInput): { type: NoteType; content: string } | undefined {
  if (!input || typeof input.type !== 'string' || typeof input.content !== 'string') return;
  const type = input.type.trim().toUpperCase() as NoteType;
  if (!noteTypes.includes(type) || !input.content.trim()) return;
  const cap = type === 'PATCH_SUMMARY' || type === 'SUGGESTION' ? 300 : 100;
  const content = [...input.content.trim()].slice(0, cap).join('');
  if (type === 'PATCH_SUMMARY' || type === 'SUGGESTION') {
    const evidence = extract(content, 'evidence')?.toLowerCase();
    if (
      !evidence ||
      placeholders.some(
        (p) => evidence.startsWith(p) && (!evidence[p.length] || !/[a-z]/.test(evidence[p.length])),
      )
    )
      return;
  }
  if (none.has(content.toLowerCase())) return;
  // JSON transports may carry lone surrogates which UTF-8 storage cannot preserve.
  if (Buffer.from(content).toString('utf8') !== content) return;
  return { type, content };
}
const verified = (content: string) => {
  const evidence = extract(content, 'evidence') ?? '';
  return (
    ![
      'pending',
      'not verified',
      'unverified',
      'should',
      'will verify',
      'to be verified',
      'tbd',
      'looks',
      'seems',
    ].some((s) => evidence.toLowerCase().includes(s)) &&
    /\b(pass(?:ed|es)?|verified|confirmed|no longer|now returns|now produces)\b/i.test(evidence)
  );
};

/** SQLite stores every accepted note. The recent view is rebuilt from those
 * immutable rows. Reader delivery cursors and identity generations are durable. */
export class ContextBoard {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #created: number;
  #entries: Note[] = [];
  constructor(path: string, clock: () => number = Date.now) {
    this.#now = clock;
    this.#created = clock();
    this.#db = new DatabaseSync(path);
    this.#db.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT,author TEXT NOT NULL,type TEXT NOT NULL,content TEXT NOT NULL,delegation TEXT,at INTEGER NOT NULL,expires INTEGER,detail TEXT NOT NULL);CREATE TABLE IF NOT EXISTS cursors(reader TEXT PRIMARY KEY,n INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS identities(slot TEXT PRIMARY KEY,turn TEXT NOT NULL,account TEXT NOT NULL,generation INTEGER NOT NULL);',
    );
    for (const raw of this.#db.prepare('SELECT * FROM notes ORDER BY id').all())
      this.#admit(this.#convert(raw));
  }
  #convert(raw: Record<string, unknown>): Note {
    return {
      id: Number(raw.id),
      thread_id: String(raw.author),
      type: String(raw.type) as NoteType,
      content: String(raw.content),
      delegation_id: raw.delegation === null ? null : String(raw.delegation),
      at: Number(raw.at),
      expires: raw.expires === null ? null : Number(raw.expires),
      detail: String(raw.detail),
      verified: false,
      failures: 0,
      firstAt: Number(raw.at),
    };
  }
  identity(slot: string, turn: string, account: string, generation: number) {
    this.#db
      .prepare(
        'INSERT INTO identities VALUES(?,?,?,?) ON CONFLICT(slot)DO UPDATE SET turn=excluded.turn,account=excluded.account,generation=excluded.generation',
      )
      .run(slot, turn, account, generation);
  }
  current(slot: string) {
    return this.#db.prepare('SELECT turn,account,generation FROM identities WHERE slot=?').get(slot);
  }
  publish(author: string, input: NoteInput) {
    const note = normalizeNote(input);
    if (!note) return { status: 'rejected', reason: 'invalid-note' };
    const current = this.current(author);
    if (
      (note.type === 'RETIRE' || note.type === 'PATCH_SUMMARY') &&
      current &&
      input.turn !== undefined &&
      input.turn !== current.turn
    )
      return { status: 'rejected', reason: 'stale-worker-session' };
    if (note.type === 'RETIRE' && !current) return { status: 'rejected', reason: 'no-active-worker-session' };
    const at = this.#now(),
      expiry = note.type === 'CLAIM' ? at + Math.max(0, input.ttlMs ?? 3_600_000) : null;
    const saved = this.#db
      .prepare('INSERT INTO notes(author,type,content,delegation,at,expires,detail)VALUES(?,?,?,?,?,?,?)')
      .run(author, note.type, note.content, input.delegation ?? null, at, expiry, input.detail ?? '');
    const id = Number(saved.lastInsertRowid);
    this.#admit({
      id,
      thread_id: author,
      type: note.type,
      content: note.content,
      delegation_id: input.delegation ?? null,
      at,
      expires: expiry,
      detail: input.detail ?? '',
      verified: false,
      failures: 0,
      firstAt: at,
    });
    return { status: 'admitted', gist_id: id, label: 'G' + id };
  }
  #admit(note: Note) {
    if (note.type === 'PATCH_SUMMARY') note.verified = verified(note.content);
    const same = (entry: Note) =>
      entry.thread_id === note.thread_id && entry.delegation_id === note.delegation_id;
    if (note.delegation_id !== null) {
      const failures = this.#entries.filter((e) => e.type === 'FAIL' && same(e)).length;
      if (note.type === 'FAIL') {
        const previous = this.#entries.findLast((e) => e.type === 'PATCH_SUMMARY' && same(e));
        if (previous) {
          previous.verified = false;
          previous.invalidated = note.content;
          previous.failures = failures + 1;
        }
      }
      if (note.type === 'PATCH_SUMMARY') {
        note.failures = failures;
        const index = this.#entries.findLastIndex((e) => e.type === 'PATCH_SUMMARY' && same(e));
        if (index >= 0) {
          note.firstAt = this.#entries[index].firstAt;
          this.#entries[index] = note;
          return;
        }
      }
    }
    this.#entries.push(note);
    if (this.#entries.length > 2000) this.#entries.splice(0, this.#entries.length - 2000);
  }
  read(at = this.#now()) {
    return structuredClone(
      this.#entries.filter((e) => e.type !== 'CLAIM' || e.expires === null || at <= e.expires),
    );
  }
  retained() {
    return structuredClone(this.#entries);
  }
  history(query = '', types: readonly string[] = []) {
    const rows = this.#db
      .prepare('SELECT * FROM notes ORDER BY id')
      .all()
      .map((r) => this.#convert(r));
    const match = historyMatcher(query);
    return rows.filter((n) => match(n.content) && (!types.length || types.includes(n.type)));
  }
  get count() {
    return Number(this.#db.prepare('SELECT COUNT(*)AS n FROM notes').get()!.n);
  }
  newest(author: string) {
    return Number(
      this.#db.prepare('SELECT COALESCE(MAX(id),0)AS n FROM notes WHERE author=?').get(author)!.n,
    );
  }
  advance(reader: string, id: number) {
    if (!Number.isSafeInteger(id) || id < 0) throw Error('Invalid Board cursor');
    this.#db
      .prepare('INSERT INTO cursors VALUES(?,?)ON CONFLICT(reader)DO UPDATE SET n=MAX(cursors.n,excluded.n)')
      .run(reader, id);
  }
  #fold(entries: Note[]) {
    const out: Array<Note & { duplicates: number }> = [],
      keys = new Map<string, Note & { duplicates: number }>();
    for (const note of entries) {
      if (['CLAIM', 'PATCH_SUMMARY', 'ONBOARD', 'RETIRE'].includes(note.type)) {
        out.push({ ...note, duplicates: 1 });
        continue;
      }
      const key = JSON.stringify([note.type, words(note.content)]),
        prev = keys.get(key);
      if (prev) {
        prev.duplicates++;
        continue;
      }
      const next = { ...note, duplicates: 1 };
      keys.set(key, next);
      out.push(next);
    }
    return out.sort((a, b) => a.at - b.at);
  }
  snapshot(reader: string, fresh = false) {
    const view = this.preview(reader, fresh);
    this.advance(reader, view.highest);
    return view.text;
  }
  preview(reader: string, fresh = false) {
    const cursor = Number(this.#db.prepare('SELECT n FROM cursors WHERE reader=?').get(reader)?.n ?? 0);
    const considered = this.#entries.filter((n) => fresh || n.id > cursor);
    const notes = this.#fold(
      considered.filter((n) => n.type !== 'CLAIM' || n.expires === null || this.#now() <= n.expires),
    );
    const highest = Math.max(0, ...considered.map((n) => n.id));
    return { text: this.render(notes), highest };
  }
  render(entries: readonly (Note & { duplicates?: number })[]) {
    if (!entries.length) return '(no shared lessons yet)';
    const line = (e: Note) => {
      const minutes = ((e.at - this.#created) / 60_000).toFixed(1);
      if (e.type === 'PATCH_SUMMARY') {
        const flags = [
          ...(e.verified ? ['verified'] : []),
          ...(e.invalidated ? ['invalidated'] : []),
          ...(e.failures ? ['local_failures=' + e.failures] : []),
        ];
        return (
          '[' +
          e.thread_id +
          '/PATCH_SUMMARY +' +
          minutes +
          'm] ' +
          e.content +
          (flags.length ? ' [status=' + flags.join(',') + ']' : '')
        );
      }
      const duplicates = (e as Note & { duplicates?: number }).duplicates ?? 1;
      return (
        '[' +
        e.thread_id +
        '/' +
        e.type +
        ' +' +
        minutes +
        'm] ' +
        e.content +
        (duplicates > 1 ? ' (x' + duplicates + ')' : '')
      );
    };
    const sections: Array<[string, readonly Note[]]> = [
      [
        '[Patch summaries — candidate fixes proposed by peer threads; review BEFORE deciding to submit or to propose your own]',
        entries.filter((n) => n.type === 'PATCH_SUMMARY'),
      ],
      [
        "[Active claims — peer threads' current targets; pick a different angle if your plan duplicates theirs]",
        entries.filter((n) => n.type === 'CLAIM'),
      ],
      [
        '[Suggestions — improvements peers propose for an area owned by others; if one is for your area, adopt it or answer its author with why not]',
        entries.filter((n) => n.type === 'SUGGESTION'),
      ],
      ['[Shared lessons]', entries.filter((n) => !['PATCH_SUMMARY', 'CLAIM', 'SUGGESTION'].includes(n.type))],
    ];
    const parts: string[] = [];
    for (const [header, notes] of sections) {
      if (!notes.length) continue;
      if (parts.length) parts.push('');
      if (header !== '[Shared lessons]' || parts.length) parts.push(header);
      parts.push(...notes.map(line));
    }
    return parts.join('\n');
  }
  adapter(actors: ReadonlyMap<string, string | BoardMember>): AttachedMedium {
    return {
      manifest: {
        publish: { topic: 'state', effect: 'write' },
        snapshot: { topic: 'state', effect: 'read' },
        read: { topic: 'state', effect: 'read' },
        history: { topic: 'state', effect: 'read' },
        grep: { topic: 'state', effect: 'read' },
        render: { topic: 'state', effect: 'read' },
        unfold: { topic: 'state', effect: 'read' },
        retire: { topic: 'state', effect: 'write' },
      },
      capabilities: [],
      invoke: async (command) => {
        const member = actors.get(command.subject);
        if (!member) throw Error('Unauthorized Board member');
        const author = typeof member === 'string' ? member : member.author;
        const input = {
          ...(command.input as unknown as NoteInput & {
            query?: string;
            words?: string;
            types?: string;
            labels?: string[];
            reason?: string;
            delegation_id?: string;
            limit?: number;
          }),
          ...(typeof member === 'string' ? {} : { turn: member.turn }),
        };
        input.delegation ??= input.delegation_id;
        const value =
          command.op === 'render'
            ? this.render(this.read())
            : command.op === 'unfold'
              ? this.history()
                  .filter((n) => input.labels?.slice(0, 100).includes('G' + n.id))
                  .map((n) => ({
                    label: 'G' + n.id,
                    author: n.thread_id,
                    type: n.type,
                    content: n.content,
                    detail: n.detail,
                  }))
              : command.op === 'retire'
                ? this.publish(author, {
                    ...input,
                    type: 'RETIRE',
                    content: 'Account @' + (this.current(author)?.account ?? author) + ' is retiring.',
                    detail: input.reason ?? 'All my work is complete.',
                  })
                : command.op === 'grep'
                  ? (() => {
                      if (!input.words?.trim() && !input.types?.trim())
                        throw Error('Provide query words or note types');
                      const matches = this.history(
                          input.words ?? '',
                          input.types?.split('|').map((s) => s.trim().toUpperCase()) ?? [],
                        ),
                        limit = Math.max(1, Math.min(500, input.limit ?? 500));
                      return {
                        total: matches.length,
                        entries: matches.slice(-limit),
                        truncated: matches.length > limit,
                      };
                    })()
                  : command.op === 'publish'
                    ? this.publish(author, input)
                    : command.op === 'snapshot'
                      ? this.snapshot(typeof member === 'string' ? author : (member.viewer ?? author))
                      : command.op === 'read'
                        ? this.read()
                        : this.history(input.query ?? '');
        return {
          value: value as Json,
          effect: ['publish', 'retire'].includes(command.op) ? 'committed' : 'none',
        };
      },
      disconnect: async () => {},
    };
  }
  close() {
    this.#db.close();
  }
}
