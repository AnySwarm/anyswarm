import { openState, closeState } from '../contracts/managed-state.js';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { commandCode, ManagedRollback, reject as fail } from '../contracts/commands.js';
import type {
  Action,
  AttachedMedium,
  ChangeRef,
  Effect,
  Lease,
  ManagedDefinition,
  ManagedWrite,
} from '../contracts/ports.js';
import type {
  Agent,
  Change,
  Cursor,
  Json,
  Lookup,
  Medium,
  MediumSpec,
  Page,
  Report,
  StartAt,
  Status,
  Topic,
} from '../contracts/sdk.js';
import { pageBytes as maxBytes, pageItems as maxItems } from '../contracts/limits.js';
import { stableStringify } from '../protocol/stable-json.js';

/** Live and durable status probes accept the same proof of an external write. */
export function matchesEffect(status: Status, operationId: string, target: Medium) {
  return (
    status.operationId === operationId &&
    typeof status.receiptRef === 'string' &&
    status.receiptRef.length > 0 &&
    status.receiptRef.length <= 256 &&
    (status.target === undefined || stableStringify(status.target) === stableStringify(target)) &&
    ((status.state === 'confirmed' && status.effect === 'committed') ||
      (status.state === 'rejected' && status.effect === 'not_committed'))
  );
}

export const PROGRAM_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS media_identity (id INTEGER PRIMARY KEY CHECK(id=1), run TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_terminal (id INTEGER PRIMARY KEY CHECK(id=1), outcome TEXT NOT NULL, change_ref TEXT);
CREATE TABLE IF NOT EXISTS program_allocations (
  operation TEXT PRIMARY KEY, agent TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,
  provider TEXT, deployment TEXT, resource_key TEXT, released INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS media_values (
  source TEXT, key TEXT, body TEXT NOT NULL, PRIMARY KEY(source, key));
CREATE TABLE IF NOT EXISTS media_changes (
  source TEXT, pos INTEGER, change_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(source, pos));
CREATE TABLE IF NOT EXISTS media_receipts (
  subject TEXT, generation INTEGER, request TEXT, operation TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL, target TEXT NOT NULL, response TEXT,
  PRIMARY KEY(subject, generation, request));
`;

export const EXTERNAL_EFFECTS_SCHEMA_SQL =
  'CREATE TABLE IF NOT EXISTS external_effects (operation TEXT PRIMARY KEY, adapter TEXT NOT NULL, decision TEXT);';

export interface MediaOptions {
  runId: string;
  path?: string;
  review?: boolean;
  existing?: boolean;
  trackExternal?: boolean;
  retention?: number;
  managed?: Readonly<Record<string, ManagedDefinition>>;
  attached?: Readonly<Record<string, AttachedMedium | (() => AttachedMedium)>>;
  /** Synchronous host decision. Persist the first match in the same commit. */
  terminal?(source: Topic): boolean;
  onAttempt?(action: Action, endpoint?: AttachedMedium): void;
  onCommit?(source: Topic, change: ChangeRef, action: Action): void;
}

interface Mount {
  ref: Medium;
  adapter: string;
  topics: Set<string>;
  routes: Map<string, Route>;
  managed?: ManagedDefinition;
  attached?: AttachedMedium;
  stopped?: boolean;
  disconnected?: boolean;
}
type Route = { topic: string; effect: 'write' | 'read' };
type Result = Effect & { operationId: string };
type Receipt = { operation: string; fingerprint: string; target: string; response: string | null };

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 256 && !name.includes('\0');
}

function encode(data: Json, bound = maxBytes): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(data, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) fail('INVALID');
      if (
        typeof value === 'object' &&
        value &&
        !Array.isArray(value) &&
        ![null, Object.prototype].includes(Object.getPrototypeOf(value))
      )
        fail('INVALID');
      if (['undefined', 'symbol', 'function'].includes(typeof value)) fail('INVALID');
      return value;
    });
  } catch {
    fail('INVALID');
  }
  if (Buffer.byteLength(encoded) > bound) fail('FULL');
  return encoded;
}

function digest(s: string) {
  return createHash('sha256').update(s).digest('base64url');
}

function sourceKey({ medium, topic }: Topic) {
  return digest(JSON.stringify([medium.run, medium.id, medium.generation, topic]));
}

function token(key: string, n: number): Cursor {
  return `${key}.${n}` as Cursor;
}

function parseCursor(key: string, cursor: Cursor) {
  if (typeof cursor !== 'string') fail('INVALID');
  const n = Number(cursor.slice(key.length + 1));
  if (!Number.isSafeInteger(n) || n < 0 || token(key, n) !== cursor) fail('INVALID');
  return n;
}

// One per Run. Private receipts outlive the bounded public change journal. A NULL
// response is a remote request that may already have executed, including after restart.
export class Media {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly options: MediaOptions;
  private readonly mounts = new Map<string, Mount>();
  private readonly retention: number;
  private inTransaction = false;
  private terminal?: ChangeRef;
  private readonly reviewed = new Map<
    string,
    { subject: string; generation: number; request: string; status: Status }
  >();

  constructor(options: MediaOptions) {
    this.options = options;
    this.retention = options.retention ?? 256;
    if (!Number.isSafeInteger(this.retention) || this.retention < 1) fail('INVALID');
    if (options.review && !options.path) fail('INVALID');
    this.db = new DatabaseSync(options.path ?? ':memory:', { readOnly: options.review ?? false });
    try {
      if (options.existing) {
        const names = new Set(
          this.db
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .all()
            .map(r => r.name),
        );
        if (
          ![
            'media_identity',
            'media_terminal',
            'media_values',
            'media_changes',
            'media_receipts',
            'program_allocations',
            'external_effects',
          ].every(n => names.has(n))
        )
          fail('CONFLICT');
        if (this.db.prepare('SELECT run FROM media_identity').get()?.run !== options.runId) fail('CONFLICT');
        this.db.exec('PRAGMA synchronous=FULL');
        return;
      }
      if (options.review) {
        if (this.db.prepare('SELECT run FROM media_identity').get()?.run !== options.runId) fail('CONFLICT');
        return;
      }
      this.db.exec('PRAGMA synchronous = FULL;');
      this.db.exec(PROGRAM_SCHEMA_SQL);
      if (options.trackExternal) this.db.exec(EXTERNAL_EFFECTS_SCHEMA_SQL);
      this.db.prepare('INSERT OR IGNORE INTO media_identity VALUES(1, ?)').run(options.runId);
      if (this.db.prepare('SELECT run FROM media_identity').get()?.run !== options.runId) fail('CONFLICT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  // Lease coordinates are private. Keep them out of the public event projection.
  // A late allocation or release may arrive after the close budget elapsed.
  allocation(agent: Agent, operation: string, lease?: Lease, released = false) {
    if (!this.options.path) return;
    const db = this.db.isOpen ? this.db : new DatabaseSync(this.options.path);
    try {
      if (db !== this.db && db.prepare('SELECT run FROM media_identity').get()?.run !== this.options.runId)
        fail('CONFLICT');
      if (!lease && !released) {
        db.prepare('INSERT INTO program_allocations(operation, agent, generation) VALUES(?,?,?)').run(
          operation,
          agent.id,
          agent.generation,
        );
        return;
      }
      const updated = db
        .prepare(
          `UPDATE program_allocations SET provider=?, deployment=?, resource_key=?, released=?
        WHERE operation=? AND agent=? AND generation=?`,
        )
        .run(
          lease?.provider ?? null,
          lease?.deployment ?? null,
          lease?.resourceKey ?? null,
          Number(released),
          operation,
          agent.id,
          agent.generation,
        );
      if (updated.changes !== 1) fail('CONFLICT');
    } finally {
      if (db !== this.db) db.close();
    }
  }

  // A crash between the initial reserve and the allocation insert cannot
  // have reached the provider yet. Validate every later release as usual.
  recoveredRelease(agent: Agent, operation: string, lease?: Lease) {
    if (!lease && !this.db.prepare('SELECT 1 FROM program_allocations WHERE operation=?').get(operation)) return;
    this.allocation(agent, operation, lease, true);
  }

  unresolved() {
    return this.db
      .prepare(
        `SELECT agent AS id FROM program_allocations WHERE released=0
      UNION ALL SELECT operation AS id FROM media_receipts WHERE response IS NULL`,
      )
      .all()
      .map(row => String(row.id));
  }

  // Open-phase finishOn calls this inside the write transaction. Other decisions
  // are accepted only when the supervisor closes admission, after setup validation.
  decide(outcome: Report['outcome'], change?: ChangeRef) {
    this.db
      .prepare('INSERT OR IGNORE INTO media_terminal VALUES(1, ?, ?)')
      .run(outcome, change ? JSON.stringify(change) : null);
  }

  outcome(): Report['outcome'] | undefined {
    return this.db.prepare('SELECT outcome FROM media_terminal WHERE id=1').get()?.outcome as
      Report['outcome'] | undefined;
  }

  terminalChange(): ChangeRef | undefined {
    if (!this.db.isOpen) return structuredClone(this.terminal);
    const row = this.db.prepare('SELECT change_ref FROM media_terminal WHERE id=1').get();
    return row?.change_ref ? JSON.parse(String(row.change_ref)) : undefined;
  }

  mount(ref: Medium, spec: MediumSpec) {
    if (this.options.review) fail('DENIED');
    if (!this.db.isOpen) fail('CLOSING');
    if (ref.run !== this.options.runId || ref.kind !== 'medium') fail('INVALID');
    if (this.mounts.has(ref.id)) fail('CONFLICT');
    const m: Mount = { adapter: spec.adapter, ref: Object.freeze({ ...ref }), topics: new Set(), routes: new Map() };
    const { managed = {}, attached = {} } = this.options;
    if (spec.adapter === 'm1.stream' && spec.ownership === 'owned') {
      const cfg = spec.config as { topics: string[] };
      if (!Array.isArray(cfg?.topics) || !cfg.topics.length || !cfg.topics.every(validName)) fail('INVALID');
      m.topics = new Set(cfg.topics);
    } else {
      if (spec.ownership === 'owned' && Object.hasOwn(managed, spec.adapter)) m.managed = managed[spec.adapter];
      if (spec.ownership === 'attached' && Object.hasOwn(attached, spec.adapter)) {
        if (spec.requires?.length) fail('UNSUPPORTED');
        const endpoint = attached[spec.adapter];
        m.attached = typeof endpoint === 'function' ? endpoint() : endpoint;
        // The factory may already own a live connection when manifest validation
        // fails. Retain it for stop(), fenced from all business operations.
        m.stopped = true;
        this.mounts.set(ref.id, m);
      }
      const def = m.managed ?? m.attached;
      if (!def) fail('UNSUPPORTED');
      for (const [name, route] of Object.entries(def.manifest)) {
        if (!validName(name) || !validName(route.topic) || !['read', 'write'].includes(route.effect)) fail('INVALID');
        // Keep implicit read/subscribe grants from invoking a custom mutation.
        if (m.managed && (name === 'subscribe' || (name === 'read' && route.effect !== 'read'))) fail('INVALID');
        m.routes.set(name, Object.freeze({ topic: route.topic, effect: route.effect }));
        m.topics.add(route.topic);
      }
    }
    // Remote endpoints have no integrated commit fence or resumable read protocol in M1.
    const offered = m.attached ? [] : ['orderedChanges', 'atomicReceipt', 'commitFence'];
    if (m.managed) offered.push('conditionalWrite');
    if (spec.requires?.some(r => !offered.includes(r))) fail('UNSUPPORTED');
    m.stopped = false;
    this.mounts.set(ref.id, m);
    return offered;
  }

  private get(ref: Medium, stopping = false): Mount {
    if (!this.db.isOpen) fail('CLOSING');
    const m = this.mounts.get(ref.id);
    if (!m || ref.kind !== 'medium' || ref.run !== m.ref.run || ref.generation !== m.ref.generation) fail('DENIED');
    if (m.stopped && !stopping) fail('CLOSING');
    return m;
  }

  isAttached(ref: Medium): boolean {
    const mount = this.mounts.get(ref.id);
    return (
      !!mount?.attached && ref.kind === 'medium' && ref.run === mount.ref.run && ref.generation === mount.ref.generation
    );
  }

  isStream(ref: Medium): boolean {
    const m = this.get(ref);
    return !m.attached && !m.managed;
  }

  supports(ref: Medium, topic: string, op: string): boolean {
    const m = this.get(ref);
    if (!m.topics.has(topic)) return false;
    if (!m.attached && (op === 'subscribe' || op === 'read')) return true;
    return m.managed || m.attached ? m.routes.get(op)?.topic === topic : op === 'append';
  }

  describe(ref: Medium, op: string, input: Json): Route {
    const m = this.get(ref);
    if (!validName(op)) fail('INVALID');
    if (m.managed || m.attached) return m.routes.get(op) ?? fail('DENIED');
    const { topic } = (input ?? {}) as { topic?: string };
    if (!topic || !m.topics.has(topic) || (op !== 'append' && op !== 'read')) fail('DENIED');
    return { topic, effect: op === 'append' ? 'write' : 'read' };
  }

  checkSubscription(source: Topic) {
    if (this.get(source.medium).attached) fail('UNSUPPORTED');
    if (!this.supports(source.medium, source.topic, 'subscribe')) fail('DENIED');
  }

  // Only the fixed statements below are reused. Reader IDs, arguments and
  // cursors are bound on every call. Never cache a result or an access check.
  private statement(sql: string) {
    let prepared = this.statements.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }

  head(source: Topic): number {
    this.checkSubscription(source);
    return Number(
      this.statement('SELECT max(pos) AS high FROM media_changes WHERE source=?').get(sourceKey(source))?.high ?? 0,
    );
  }

  cursor(source: Topic, n: number): Cursor {
    this.checkSubscription(source);
    if (!Number.isSafeInteger(n) || n < 0) fail('INVALID');
    return token(sourceKey(source), n);
  }

  position(source: Topic, after: StartAt) {
    const high = this.head(source);
    const key = sourceKey(source);
    const start = after === 'beginning' ? 0 : after === 'now' ? high : parseCursor(key, after);
    if (start > high) fail('INVALID');
    if (start < high - this.retention) fail('GAP');
    return { after: token(key, start), through: token(key, high) };
  }

  page(source: Topic, after: Cursor, through: Cursor, limit: number): Omit<Page, 'proof'> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxItems) fail('INVALID');
    const key = sourceKey(source);
    const low = parseCursor(key, after);
    const high = parseCursor(key, through);
    const latest = this.head(source);
    if (low > high || high > latest) fail('INVALID');
    if (low < latest - this.retention) fail('GAP');
    const rows = this
      .statement(
        `
      SELECT pos, change_id, body FROM media_changes
      WHERE source=? AND pos>? AND pos<=? ORDER BY pos LIMIT ?`,
      )
      .all(key, low, high, limit);
    const items: Change[] = [];
    let bytes = 256;
    for (const row of rows) {
      if (row.pos !== low + items.length + 1) fail('GAP');
      const item = {
        id: String(row.change_id),
        cursor: token(key, Number(row.pos)),
        data: JSON.parse(String(row.body)),
      };
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (bytes > maxBytes) break;
      items.push(item);
    }
    if (low < high && !items.length) fail('GAP');
    return { items, through: token(key, low + items.length), hasMore: low + items.length < high };
  }

  readTopic(source: Topic, opts: { after: StartAt; limit: number }) {
    const { after, through } = this.position(source, opts.after);
    return this.page(source, after, through, opts.limit);
  }

  private receipt(key: Lookup, subject?: string, generation?: number): Receipt | undefined {
    const byOperation = 'operationId' in key;
    const rows = this
      .statement(
        `SELECT operation, fingerprint, target, response FROM media_receipts
      WHERE ${byOperation ? 'operation' : 'request'}=? AND (? IS NULL OR subject=?) AND (? IS NULL OR generation=?) LIMIT 2`,
      )
      .all(
        byOperation ? key.operationId : key.requestId,
        subject ?? null,
        subject ?? null,
        generation ?? null,
        generation ?? null,
      );
    if (rows.length > 1) fail('CONFLICT');
    return rows[0] as unknown as Receipt | undefined;
  }

  lookup(key: Lookup, subject?: string, generation?: number): Status | undefined {
    if (!this.db.isOpen) {
      const rows = 'operationId' in key ? [this.reviewed.get(key.operationId)] : this.reviewed.values();
      let match: Status | undefined;
      for (const entry of rows) {
        if (!entry || ('requestId' in key && entry.request !== key.requestId)) continue;
        if (subject !== undefined && entry.subject !== subject) continue;
        if (generation !== undefined && entry.generation !== generation) continue;
        if (match) fail('CONFLICT');
        match = entry.status;
      }
      return structuredClone(match);
    }
    const row = this.receipt(key, subject, generation);
    if (!row) return;
    return this.status(row);
  }

  private status(row: Receipt): Status {
    const base = { operationId: row.operation, target: JSON.parse(row.target) };
    if (this.options.trackExternal) {
      const resolved = this.statement('SELECT decision FROM external_effects WHERE operation=?').get(row.operation);
      if (resolved?.decision) return { ...base, ...JSON.parse(String(resolved.decision)) };
    }
    if (row.response === null) return { ...base, state: 'unknown', effect: 'unknown' };
    const result: Result = JSON.parse(row.response);
    return {
      ...base,
      state: 'confirmed',
      receiptRef: row.operation,
      ...(result.effect === 'none' ? {} : { effect: result.effect }),
      ...(result.version ? { version: result.version } : {}),
    };
  }

  async invoke(action: Action, requestId: string, check: () => void): Promise<Result> {
    if (this.inTransaction) fail('CONFLICT');
    const { subject, generation, operationId, medium, op } = action;
    const mount = this.get(medium);
    const input: Json = JSON.parse(encode(action.input));
    const route = this.describe(medium, op, input);
    const source = { medium: mount.ref, topic: route.topic };
    const verify = () => {
      if (mount.stopped || action.signal.aborted) fail('CLOSING');
      check();
    };
    verify();
    const fingerprint = digest(stableStringify([mount.ref, op, input]));
    const previous = this.receipt({ requestId }, subject, generation);
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail('CONFLICT');
      if (this.options.trackExternal && mount.attached && route.effect === 'write') {
        const status = this.status(previous);
        if (status.effect === 'not_committed') fail('CONFLICT', previous.operation);
        if (status.effect === 'committed' && previous.response !== null)
          return { ...JSON.parse(previous.response), effect: 'committed' };
      }
      if (previous.response === null) fail('UNKNOWN', previous.operation);
      return JSON.parse(previous.response);
    }
    const save = (result: Result | null) =>
      this.statement('INSERT INTO media_receipts VALUES(?, ?, ?, ?, ?, ?, ?)')
        .run(
          subject,
          generation,
          requestId,
          operationId,
          fingerprint,
          JSON.stringify(mount.ref),
          result && JSON.stringify(result),
        );

    const command = Object.freeze({ ...action, medium: mount.ref, input });
    if (mount.attached) {
      // Replay precedes validation. A local refusal must never become an uncertain remote write.
      if (mount.attached.validate) {
        mount.attached.validate(command);
        verify();
      }
      if (this.options.trackExternal && route.effect === 'write') {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          save(null);
          this.statement('INSERT INTO external_effects VALUES(?,?,NULL)').run(operationId, mount.adapter);
          this.db.exec('COMMIT');
        } catch (error) {
          this.db.exec('ROLLBACK');
          throw error;
        }
      } else save(null);
      let result: Result;
      try {
        // Receipt persistence can wait on storage. Fence again before external I/O.
        verify();
        this.options.onAttempt?.(command, mount.attached);
        const reply = await mount.attached.invoke(command);
        // A remote return alone gives no evidence of a durable local commit.
        result = {
          value: JSON.parse(encode(reply.value)),
          effect: route.effect === 'read' ? 'none' : 'unverified',
          operationId,
        };
        // The request has left the host. If the grant changed in flight,
        // keep the pending receipt unknown and withhold the remote payload.
        verify();
        this.statement('UPDATE media_receipts SET response=? WHERE operation=?')
          .run(JSON.stringify(result), operationId);
      } catch {
        fail('UNKNOWN', operationId);
      }
      return result;
    }

    // No await between the first authorization and COMMIT. The adapter can only
    // touch the selected topic via a transaction-scoped handle.
    const key = sourceKey(source);
    const writable = route.effect === 'write';
    let active = true;
    let change: ChangeRef | undefined;
    function guard(write = false) {
      if (!active) fail('CLOSING');
      if (write && !writable) fail('DENIED');
    }
    const tx: ManagedWrite = {
      checkAuthorityAtCommit() {
        guard();
        verify();
      },
      get: name => {
        guard();
        if (!validName(name)) fail('INVALID');
        const row = this.statement('SELECT body FROM media_values WHERE source=? AND key=?').get(key, name);
        return row ? JSON.parse(String(row.body)) : undefined;
      },
      put: (name, value) => {
        guard(true);
        if (!validName(name)) fail('INVALID');
        this.statement('INSERT OR REPLACE INTO media_values VALUES(?, ?, ?)').run(key, name, encode(value));
      },
      append: (topic, data) => {
        guard(true);
        if (topic !== route.topic) fail('DENIED');
        if (change) fail('CONFLICT');
        const pos = this.head(source) + 1;
        const ref = Object.freeze({ changeId: randomUUID(), topic, cursor: token(key, pos) });
        this.statement('INSERT INTO media_changes VALUES(?, ?, ?, ?)')
          .run(key, pos, ref.changeId, encode(data, maxBytes - 512));
        this.statement('DELETE FROM media_changes WHERE source=? AND pos<=?').run(key, pos - this.retention);
        change = ref;
        return ref;
      },
    };

    let result: Result;
    this.options.onAttempt?.(command);
    let committed = false;
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      openState(tx, () => guard(true));
      let value: Json;
      if (mount.managed) {
        verify();
        value = mount.managed.run(tx, command);
      } else if (op === 'append') {
        value = tx.append(route.topic, (input as { data: Json }).data);
      } else {
        const { after = 'beginning', limit = maxItems } = input as { after?: StartAt; limit?: number };
        const page = this.readTopic(source, { after, limit });
        value = { ...page, items: page.items.map(item => ({ ...item })) };
      }
      active = false;
      result = {
        operationId,
        value: JSON.parse(encode(value)),
        effect: writable ? 'committed' : 'none',
        ...(writable ? { version: change?.cursor ?? operationId } : {}),
      };
      save(result);
      if (change && this.options.terminal?.(source)) {
        this.decide('completed', change);
      }
      verify();
      this.db.exec('COMMIT');
      committed = true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      const code = commandCode(error, 'UNKNOWN');
      if (mount.managed && writable && (code === 'FULL' || code === 'UNAVAILABLE'))
        throw new ManagedRollback(code, operationId);
      if (error instanceof Error && error.message === 'CONFLICT') fail('CONFLICT', operationId);
      throw error;
    } finally {
      active = false;
      closeState(tx, committed);
      this.inTransaction = false;
    }
    if (change) this.options.onCommit?.(source, change, command);
    return result;
  }

  // Cold reconciliation is status-only. Never reconstruct an invocation from a
  // lost response. Only the deployment's original adapter can attest the effect.
  pendingEffects() {
    if (!this.options.trackExternal) return [];
    return this.db
      .prepare('SELECT operation,adapter FROM external_effects WHERE decision IS NULL')
      .all()
      .map(r => ({ operationId: String(r.operation), adapter: String(r.adapter) }));
  }

  resolveEffect(operationId: string, status: Status) {
    if (this.options.review || !this.options.trackExternal) fail('DENIED');
    const receipt = this.receipt({ operationId });
    if (!receipt || !matchesEffect(status, operationId, JSON.parse(receipt.target))) return false;
    const saved = { state: status.state, effect: status.effect, receiptRef: status.receiptRef };
    return (
      this.db
        .prepare('UPDATE external_effects SET decision=? WHERE operation=? AND decision IS NULL')
        .run(JSON.stringify(saved), operationId).changes === 1
    );
  }

  async stop(ref: Medium) {
    const m = this.get(ref, true);
    m.stopped = true;
    if (m.attached && !m.disconnected) {
      await m.attached.disconnect();
      m.disconnected = true;
    }
  }

  close() {
    if (!this.db.isOpen) return;
    // Keep the operator's lookup available without retaining payloads or an open
    // SQLite handle. A remote reply still outstanding at this point stays unknown.
    // A fresh instance opened only to verify an existing receipt needs no cache.
    if (this.mounts.size) {
      const rows = this.db.prepare('SELECT * FROM media_receipts');
      for (const row of rows.iterate()) {
        const status = this.status(row as unknown as Receipt);
        this.reviewed.set(status.operationId, {
          subject: String(row.subject),
          generation: Number(row.generation),
          request: String(row.request),
          status,
        });
      }
    }
    this.terminal = this.terminalChange();
    this.statements.clear();
    this.db.close();
    this.mounts.clear();
  }
}
