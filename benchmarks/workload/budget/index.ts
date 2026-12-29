import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type Identity = { campaign: string; arm: string; exchange: string; attempt: number };
export type ArmBudget = { id: string; attempts: number; costUnits: number } & (
  | { mode: 'worst-case'; maxWorstUnits: number }
  | { mode: 'dedicated-quota'; quotaEnforced: true }
);
export type BudgetPlan = {
  schema: 1;
  traffic: 'controlled';
  campaign: string;
  attempts: number;
  costUnits: number;
  deadlineMs: number;
  authorization: 'simulation-only';
  arms: ArmBudget[];
};
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export const planDigest = (plan: BudgetPlan) => createHash('sha256').update(canonical(plan)).digest('hex');
const integer = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const validId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(id);
function check(value: unknown): asserts value {
  if (!value) throw Object.assign(Error('BLOCKED'), { code: 'BLOCKED' });
}
function validate(plan: BudgetPlan) {
  check(
    plan && plan.schema === 1 && plan.traffic === 'controlled' && plan.authorization === 'simulation-only',
  );
  check(
    validId(plan.campaign) && integer(plan.attempts) && integer(plan.costUnits) && integer(plan.deadlineMs),
  );
  check(
    Array.isArray(plan.arms) &&
      plan.arms.length > 0 &&
      new Set(plan.arms.map((a) => a.id)).size === plan.arms.length,
  );
  for (const arm of plan.arms) {
    check(validId(arm.id) && integer(arm.attempts) && integer(arm.costUnits));
    check(arm.attempts <= plan.attempts && arm.costUnits <= plan.costUnits);
    check(
      arm.mode === 'worst-case'
        ? integer(arm.maxWorstUnits)
        : arm.mode === 'dedicated-quota' && arm.quotaEnforced === true,
    );
  }
}
type State = {
  attempts: number;
  spent: number;
  held: number;
  frozen: number;
  closed: number;
  current_arm: string | null;
};
type Arm = { id: string; attempts: number; spent: number; held: number; funded: number; complete: number };
type Attempt = {
  identity: string;
  arm: string;
  exchange: string;
  attempt: number;
  held: number;
  state: string;
};

/** A local simulation ledger. It exposes no provider route or model configuration. */
export class BudgetLedger {
  readonly #db: DatabaseSync;
  readonly #plan: BudgetPlan;
  #closed = false;
  constructor(path: string, plan: BudgetPlan, digest: string) {
    validate(plan);
    check(digest === planDigest(plan));
    this.#plan = structuredClone(plan);
    const db = new DatabaseSync(path);
    this.#db = db;
    try {
      db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
      db.exec(`CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS campaign (id INTEGER PRIMARY KEY CHECK(id=1), attempts INTEGER NOT NULL DEFAULT 0, spent INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, frozen INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0, current_arm TEXT);
        CREATE TABLE IF NOT EXISTS arms (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0, spent INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, funded INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS attempts (identity TEXT PRIMARY KEY, arm TEXT NOT NULL, exchange TEXT NOT NULL, attempt INTEGER NOT NULL, held INTEGER NOT NULL, state TEXT NOT NULL, actual INTEGER);`);
      this.#transaction(() => {
        db.prepare('INSERT OR IGNORE INTO config VALUES (1,?)').run(digest);
        check(
          (db.prepare('SELECT digest FROM config WHERE id=1').get() as { digest: string }).digest === digest,
        );
        db.exec('INSERT OR IGNORE INTO campaign(id) VALUES (1)');
        for (const arm of plan.arms) db.prepare('INSERT OR IGNORE INTO arms(id) VALUES (?)').run(arm.id);
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  #transaction<T>(fn: () => T): T {
    check(!this.#closed);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.#db.exec('COMMIT');
      return value;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }
  #identity(id: Identity) {
    check(id && id.campaign === this.#plan.campaign && validId(id.arm) && validId(id.exchange));
    check(Number.isInteger(id.attempt) && id.attempt >= 1 && id.attempt <= 3);
    check(this.#plan.arms.some((a) => a.id === id.arm));
    return canonical(id);
  }
  #state() {
    return this.#db.prepare('SELECT * FROM campaign WHERE id=1').get() as State;
  }
  #arm(id: string) {
    return this.#db.prepare('SELECT * FROM arms WHERE id=?').get(id) as Arm;
  }
  reserve(id: Identity, worstUnits: number, nowMs = Date.now()): boolean {
    const identity = this.#identity(id);
    check(integer(worstUnits) && integer(nowMs));
    const config = this.#plan.arms.find((a) => a.id === id.arm)!;
    if (config.mode === 'worst-case') check(worstUnits <= config.maxWorstUnits);
    return this.#transaction(() => {
      const state = this.#state(),
        arm = this.#arm(id.arm);
      if (state.closed || state.frozen || nowMs >= this.#plan.deadlineMs || arm.complete) return false;
      if (state.current_arm !== null && state.current_arm !== id.arm) return false;
      if (this.#plan.arms.find((a) => !this.#arm(a.id).complete)?.id !== id.arm) return false;
      if (this.#db.prepare('SELECT 1 FROM attempts WHERE identity=?').get(identity)) return false;
      const prior = this.#db
        .prepare('SELECT attempt,state FROM attempts WHERE arm=? AND exchange=? ORDER BY attempt')
        .all(id.arm, id.exchange) as { attempt: number; state: string }[];
      // Retry numbers cannot skip an attempt or overlap an unaccounted response.
      if (id.attempt !== prior.length + 1 || prior.some((a) => a.state !== 'settled')) return false;
      if (state.attempts >= this.#plan.attempts || arm.attempts >= config.attempts) return false;
      const held = config.mode === 'worst-case' ? worstUnits : 0;
      const fund = config.mode === 'dedicated-quota' && !arm.funded ? config.costUnits : 0;
      if (
        held > config.costUnits - arm.spent - arm.held ||
        held + fund > this.#plan.costUnits - state.spent - state.held
      )
        return false;
      this.#db
        .prepare('INSERT INTO attempts VALUES(?,?,?,?,?,?,NULL)')
        .run(identity, id.arm, id.exchange, id.attempt, held, 'reserved');
      this.#db
        .prepare('UPDATE campaign SET attempts=attempts+1,held=held+?,current_arm=? WHERE id=1')
        .run(held + fund, id.arm);
      this.#db
        .prepare('UPDATE arms SET attempts=attempts+1,held=held+?,funded=MAX(funded,?) WHERE id=?')
        .run(held, Number(config.mode === 'dedicated-quota'), id.arm);
      return true;
    });
  }
  settle(id: Identity, actualUnits: number): boolean {
    const identity = this.#identity(id);
    check(integer(actualUnits));
    return this.#transaction(() => {
      const row = this.#db.prepare('SELECT * FROM attempts WHERE identity=?').get(identity) as
        | Attempt
        | undefined;
      if (!row || row.state === 'settled') return false;
      const config = this.#plan.arms.find((a) => a.id === id.arm)!,
        arm = this.#arm(id.arm);
      check(actualUnits <= (config.mode === 'worst-case' ? row.held : config.costUnits - arm.spent));
      this.#db
        .prepare("UPDATE attempts SET state='settled',actual=?,held=0 WHERE identity=?")
        .run(actualUnits, identity);
      if (config.mode === 'worst-case')
        this.#db
          .prepare('UPDATE campaign SET held=held-?,spent=spent+? WHERE id=1')
          .run(row.held, actualUnits);
      this.#db
        .prepare('UPDATE arms SET held=held-?,spent=spent+? WHERE id=?')
        .run(row.held, actualUnits, id.arm);
      return true;
    });
  }
  unknown(id: Identity): boolean {
    const identity = this.#identity(id);
    return this.#transaction(() => {
      const changed = this.#db
        .prepare("UPDATE attempts SET state='unknown' WHERE identity=? AND state='reserved'")
        .run(identity).changes;
      if (changed) this.#db.exec('UPDATE campaign SET frozen=1 WHERE id=1');
      return changed === 1;
    });
  }
  resumeAfterReconciliation(): boolean {
    return this.#transaction(() => {
      if (this.#db.prepare("SELECT 1 FROM attempts WHERE state='unknown'").get()) return false;
      const changed = this.#db
        .prepare('UPDATE campaign SET frozen=0 WHERE id=1 AND frozen=1 AND closed=0')
        .run().changes;
      return changed === 1;
    });
  }
  finishArm(id: string, cleanupConfirmed: boolean): boolean {
    check(typeof cleanupConfirmed === 'boolean');
    return this.#transaction(() => {
      const state = this.#state(),
        arm = this.#arm(id);
      if (!arm || state.current_arm !== id || !cleanupConfirmed || state.frozen || arm.complete) return false;
      if (this.#db.prepare("SELECT 1 FROM attempts WHERE arm=? AND state!='settled'").get(id)) return false;
      const config = this.#plan.arms.find((a) => a.id === id)!;
      if (config.mode === 'dedicated-quota')
        this.#db
          .prepare('UPDATE campaign SET held=held-?,spent=spent+? WHERE id=1')
          .run(config.costUnits, arm.spent);
      this.#db.prepare('UPDATE arms SET complete=1 WHERE id=?').run(id);
      this.#db.exec('UPDATE campaign SET current_arm=NULL WHERE id=1');
      return true;
    });
  }
  stop() {
    this.#transaction(() => this.#db.exec('UPDATE campaign SET closed=1 WHERE id=1'));
  }
  snapshot() {
    const row = this.#state();
    return {
      campaign: {
        attempts: row.attempts,
        spentUnits: row.spent,
        heldUnits: row.held,
        frozen: !!row.frozen,
        closed: !!row.closed,
      },
      currentArm: row.current_arm,
      arms: this.#db.prepare('SELECT * FROM arms ORDER BY id').all(),
      pending: this.#db
        .prepare(
          "SELECT arm,exchange,attempt,state,held FROM attempts WHERE state!='settled' ORDER BY arm,exchange,attempt",
        )
        .all(),
    };
  }
  close() {
    if (!this.#closed) {
      this.#closed = true;
      this.#db.close();
    }
  }
}
