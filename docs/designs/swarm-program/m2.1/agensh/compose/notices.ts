import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionEnvironment, NativeReply, NativeInput } from '@anyswarm/core/sessions';
export type Notice = {
  id: string;
  kind: 'direct-message' | 'board-gist' | 'group';
  text: string;
  gist?: number;
};
export type NoticeLease = { token: string; notices: Notice[] };
/** A tool reply carries urgent private messages and Board gists, preserving the
 * underlying result. Group messages remain in the normal turn queue. */
export class NoticeBroker {
  readonly #db: DatabaseSync;
  constructor(
    path: string,
    readonly now: () => number = Date.now,
    readonly leaseMs = 30_000,
  ) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(
      'CREATE TABLE IF NOT EXISTS notices(seq INTEGER PRIMARY KEY AUTOINCREMENT,account TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,token TEXT,expires INTEGER,UNIQUE(account,id));',
    );
  }
  enqueue(account: string, notice: Notice) {
    this.#db
      .prepare("INSERT OR IGNORE INTO notices(account,id,body,state)VALUES(?,?,?,'pending')")
      .run(account, notice.id, JSON.stringify(notice));
  }
  claim(account: string): NoticeLease | undefined {
    const now = this.now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db
        .prepare(
          "UPDATE notices SET state='pending',token=NULL,expires=NULL WHERE account=? AND state='leased' AND expires<?",
        )
        .run(account, now);
      if (this.#db.prepare("SELECT 1 FROM notices WHERE account=? AND state='leased' LIMIT 1").get(account)) {
        this.#db.exec('COMMIT');
        return;
      }
      const rows = this.#db
        .prepare("SELECT id,body FROM notices WHERE account=? AND state='pending' ORDER BY seq")
        .all(account)
        .filter((row) => (JSON.parse(String(row.body)) as Notice).kind !== 'group');
      if (!rows.length) {
        this.#db.exec('COMMIT');
        return;
      }
      const token = randomUUID(),
        update = this.#db.prepare(
          "UPDATE notices SET state='leased',token=?,expires=? WHERE account=? AND id=?",
        );
      for (const row of rows) update.run(token, now + this.leaseMs, account, String(row.id));
      this.#db.exec('COMMIT');
      return { token, notices: rows.map((row) => JSON.parse(String(row.body)) as Notice) };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }
  confirm(account: string, token: string) {
    const result = this.#db
      .prepare(
        "UPDATE notices SET state='shown' WHERE account=? AND token=? AND state='leased' AND expires>=?",
      )
      .run(account, token, this.now());
    return result.changes > 0;
  }
  state(account: string, id: string) {
    return String(
      this.#db.prepare('SELECT state FROM notices WHERE account=? AND id=?').get(account, id)?.state ??
        'absent',
    );
  }
  holdPrompt(account: string, ids: readonly string[]) {
    const token = randomUUID();
    const hold = this.#db.prepare(
      "UPDATE notices SET state='prompt',token=? WHERE account=? AND id=? AND state='pending'",
    );
    for (const id of ids) hold.run(token, account, id);
    return (confirmed: boolean) => {
      this.#db
        .prepare("UPDATE notices SET state=?,token=NULL WHERE account=? AND token=? AND state='prompt'")
        .run(confirmed ? 'shown' : 'pending', account, token);
    };
  }
  sentInPrompt(account: string, ids: readonly string[]) {
    const update = this.#db.prepare(
      "UPDATE notices SET state='shown',token=NULL,expires=NULL WHERE account=? AND id=? AND state='pending'",
    );
    for (const id of ids) update.run(account, id);
  }
  shown(account: string) {
    return this.#db
      .prepare("SELECT body FROM notices WHERE account=? AND state='shown' ORDER BY seq")
      .all(account)
      .flatMap((row) => {
        const n = JSON.parse(String(row.body)) as Notice;
        return n.gist === undefined ? [] : [n.gist];
      });
  }
  close() {
    this.#db.close();
  }
}
export type ReplyDelivery = { account: string; call: string; lease: NoticeLease };
/** The Session observer runs before the Environment emits a reply. Therefore it
 * cannot acknowledge delivery. This wrapper attaches notices to the reply and
 * waits for a native transport event emitted after the write callback instead. */
export function noticeEnvironment(
  environment: ExecutionEnvironment,
  broker: NoticeBroker,
  accountForLease: (resourceKey: string, input: NativeInput<string>) => string,
  options: {
    prepared?: (delivery: ReplyDelivery) => Promise<void>;
    delivered?: (delivery: ReplyDelivery) => void;
  } = {},
) {
  const active = new Map<string, ReplyDelivery>();
  const wrapped: ExecutionEnvironment = {
    ...environment,
    execute(lease, command, io) {
      const account = accountForLease(lease.resourceKey, JSON.parse(io.input) as NativeInput<string>);
      return environment.execute(lease, command, {
        ...io,
        async onLine(line) {
          const frame = JSON.parse(line) as { type: string; name?: string; data?: { call?: string } };
          if (frame.type === 'event' && frame.name === 'agensh.reply.emitted' && frame.data?.call) {
            const key = JSON.stringify([account, frame.data.call]),
              delivery = active.get(key);
            if (delivery) {
              const confirmed = broker.confirm(account, delivery.lease.token);
              active.delete(key);
              if (confirmed) options.delivered?.(delivery);
            }
          }
          const reply = await io.onLine(line);
          if (!reply) return;
          const result = JSON.parse(reply) as NativeReply;
          if (!result.ok) return reply;
          const claimed = broker.claim(account);
          if (!claimed) return reply;
          const delivery = { account, call: result.id, lease: claimed };
          active.set(JSON.stringify([account, result.id]), delivery);
          await options.prepared?.(delivery);
          const value = result.value;
          const object = value as Record<string, unknown> | null;
          const content =
            typeof value === 'object' &&
            object !== null &&
            !Array.isArray(value) &&
            Array.isArray(object.content)
              ? object.content
              : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
          return JSON.stringify({
            ...result,
            value: { content: [...content, ...claimed.notices.map((n) => ({ type: 'text', text: n.text }))] },
          });
        },
      });
    },
    stop: (lease) => environment.stop(lease),
    readFile: (...args) => environment.readFile(...args),
  };
  return wrapped;
}
