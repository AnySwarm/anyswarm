import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
export type InboxEvent = {
  id: string;
  kind: string;
  text: string;
  kickoff?: boolean;
  [key: string]: unknown;
};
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
    options: { confirmation?: 'receiver' | 'recipient' } = {},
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
    const confirmLater = options.confirmation === 'recipient';
    const update = this.#db.prepare(
      "UPDATE events SET state=?,attempts=attempts+1,retry_at=? WHERE id=? AND state<>'sent'",
    );
    try {
      await receiver(batch.map((row) => JSON.parse(String(row.body)) as InboxEvent));
      for (const row of batch) update.run(confirmLater ? 'admitted' : 'sent', 0, String(row.id));
      this.#first = false;
      return true;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const state =
        confirmLater && !['FULL', 'DENIED', 'CLOSING', 'INVALID'].includes(code ?? '') ? 'unknown' : 'failed';
      for (const row of batch) update.run(state, this.now() + this.retryMs, String(row.id));
      return false;
    }
  }
  /** Reservation records uncertainty before queue insertion. Only explicit
   * refusal releases it; neither queue acceptance nor settlement consumes it. */
  reserve(ids: readonly string[]) {
    const update = this.#db.prepare("UPDATE events SET state='admitted' WHERE id=? AND state<>'sent'");
    for (const id of ids) update.run(id);
  }
  refused(ids: readonly string[]) {
    const update = this.#db.prepare("UPDATE events SET state='failed',retry_at=? WHERE id=? AND state<>'sent'");
    for (const id of ids) update.run(this.now() + this.retryMs, id);
  }
  states() {
    return this.#db
      .prepare('SELECT id AS event,state,attempts FROM events ORDER BY seq')
      .all()
      .map((row) => ({ event: String(row.event), state: String(row.state), attempts: Number(row.attempts) }));
  }
  acknowledge(ids: readonly string[]) {
    const update = this.#db.prepare(
      "UPDATE events SET state='sent',attempts=CASE WHEN state='admitted' THEN attempts ELSE attempts+1 END WHERE id=? AND state<>'sent'",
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
  const groups = events.filter((event) =>
    ['post', 'group', 'post_edited', 'post_deleted'].includes(event.kind),
  );
  if (groups.length <= 32) return { inline: [...events], path: undefined, reference: undefined, mentions: 0 };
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
  return {
    inline: events.filter((e) => !groups.includes(e) || ids.has(e.id)),
    path,
    reference: '.agensh-group-history/' + basename(path),
    mentions,
  };
}

export type GroupHistoryFile = { reference: string; body: string };
/** Stage private history in the same lease as the native client. The reference
 * is relative to its private project and carries no host filesystem path. */
export function groupHistoryInput(
  command: import('@anyswarm/core/sessions').SessionCommand,
  files: readonly GroupHistoryFile[],
  input: string,
  node = '/usr/bin/node',
): { command: import('@anyswarm/core/sessions').SessionCommand; input: string } {
  if (!files.length) return { command, input };
  let bytes = 0;
  for (const file of files) {
    if (!/^\.agensh-group-history\/group-messages-[a-f0-9]+\.jsonl$/.test(file.reference))
      throw Error('Invalid group history reference');
    bytes += Buffer.byteLength(file.body);
  }
  if (bytes > 16 * 1024 * 1024) throw Error('Group history staging limit');
  const stage = `
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),rl=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
(async()=>{const reader=rl[Symbol.asyncIterator](),first=await reader.next();
if(first.done)throw Error('Missing history payload');
const {files,input}=JSON.parse(first.value);
for(const f of files){
 const dir=path.dirname(f.reference);fs.mkdirSync(dir,{recursive:true,mode:448});
 if(fs.lstatSync(dir).isSymbolicLink())throw Error('Linked history directory');
 const fd=fs.openSync(f.reference,fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,384);
 try{fs.writeFileSync(fd,f.body);fs.fchmodSync(fd,384);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
const child=cp.spawn(process.argv[1],process.argv.slice(2),{stdio:['pipe','inherit','inherit'],env:process.env});
child.stdin.on('error',()=>{});child.stdin.write(input+'\\n');
void(async()=>{for await(const line of reader)child.stdin.write(line+'\\n')})().catch(()=>child.kill('SIGTERM'));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{process.exitCode=1;rl.close();process.stdin.destroy()});child.on('exit',(code,signal)=>{process.exitCode=code??(signal?1:0);rl.close();process.stdin.destroy()});
})().catch(error=>{console.error(error.message);process.exitCode=1;rl.close();process.stdin.destroy()});
`;
  let identity: { self?: unknown; activation?: unknown } = {};
  try {
    const { self, activation } = JSON.parse(input);
    identity = { self, activation };
  } catch {
    /* Text-only staging has no observer identity. */
  }
  return {
    command: {
      command: node,
      args: ['-e', stage, command.command, ...(command.args ?? [])],
      env: command.env,
    },
    // Preserve only identity for opaque routing decorators below this adapter.
    // Settings remain in the original frame, which only the child receives.
    input: JSON.stringify({ ...identity, files, input }),
  };
}
