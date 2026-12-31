import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  requireValue,
  type Command,
  type Project,
  type Receipt,
  type View,
} from "./contracts.js";

function openControlDatabase(path: string, deadline: number) {
  let last: unknown = Error("database is locked");
  while (Date.now() < deadline) {
    const db = new DatabaseSync(path);
    try {
      // Keep each initialization attempt short so the overall retry is bounded.
      db.exec("PRAGMA busy_timeout=100;");
      db.exec(
        `PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS launches(launch TEXT PRIMARY KEY,project TEXT,directory TEXT,request TEXT,hash TEXT,config TEXT,created INTEGER,deadline INTEGER,state TEXT,pid INTEGER,port INTEGER,token TEXT,run TEXT,view TEXT,UNIQUE(project,request)); CREATE TABLE IF NOT EXISTS commands(launch TEXT,request TEXT,hash TEXT,state TEXT,result TEXT,PRIMARY KEY(launch,request)); CREATE TABLE IF NOT EXISTS cursors(launch TEXT,client TEXT,sequence INTEGER,PRIMARY KEY(launch,client));`,
      );
      db.exec("PRAGMA busy_timeout=5000;");
      return db;
    } catch (error) {
      db.close();
      last = error;
      if (!String((error as Error)?.message ?? error).includes("database is locked")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  throw last;
}
export function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + stable(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export const digest = (v: unknown) =>
  createHash("sha256").update(stable(v)).digest("hex");
export function privateRoot(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  requireValue(
    st.isDirectory() &&
      st.uid === process.getuid?.() &&
      !(st.mode & 0o077) &&
      realpathSync(path) === resolve(path),
    "DENIED",
  );
  return path;
}
export function projectIdentity(cwd: string): Project {
  const launchDirectory = realpathSync(cwd);
  let directory = launchDirectory;
  try {
    directory = realpathSync(
      execFileSync(process.platform === "darwin" ? "/usr/bin/git" : "git", ["-C", directory, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
  } catch {}
  const s = lstatSync(directory, { bigint: true });
  requireValue(s.isDirectory());
  return {
    directory,
    launchDirectory,
    identity: digest([String(s.dev), String(s.ino), String(s.birthtimeNs)]),
  };
}
export type Row = {
  launch: string;
  project: string;
  directory: string;
  request: string;
  hash: string;
  config: string;
  created: number;
  deadline: number;
  state: string;
  pid: number | null;
  port: number | null;
  token: string;
  run: string | null;
  view: string | null;
};
export class ControlStore {
  readonly root: string;
  private readonly db: DatabaseSync;
  constructor(
    root = process.env.ANYSWARM_CONTROL_ROOT ??
      join(homedir(), ".anyswarm", "control-v1"),
  ) {
    this.root = privateRoot(resolve(root));
    this.db = openControlDatabase(join(this.root, "control.sqlite"), Date.now() + 5000);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS close_requests(launch TEXT,request TEXT,PRIMARY KEY(launch,request));",
    );
    const closeColumns = this.db.prepare("PRAGMA table_info(close_requests)").all() as Array<{ name: string; pk: number }>;
    if (closeColumns.some((column) => column.name === "launch" && column.pk === 1)) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE close_requests_v2(launch TEXT,request TEXT,PRIMARY KEY(launch,request)); INSERT OR IGNORE INTO close_requests_v2 SELECT launch,request FROM close_requests; DROP TABLE close_requests; ALTER TABLE close_requests_v2 RENAME TO close_requests; COMMIT;");
    }
    this.db
      .prepare(
        "UPDATE launches SET state='unreachable' WHERE state='reserved' AND pid IS NULL AND created<?",
      )
      .run(Date.now() - 10000);
  }
  close() {
    this.db.close();
  }
  reserve(project: Project, command: Command): Receipt {
    requireValue(
      this.root !== project.directory &&
        !this.root.startsWith(project.directory + "/"),
      "CONTROL_ROOT_OVERLAPS_PROJECT",
    );
    const hash = digest({
      ...command,
      requestId: undefined,
      client: undefined,
      cursor: undefined,
    });
    const id = randomUUID(),
      now = Date.now();
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO launches VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL,?,NULL,NULL)",
      )
      .run(
        id,
        project.identity,
        project.directory,
        command.requestId!,
        hash,
        JSON.stringify({
          ...command,
          launchDirectory: project.launchDirectory,
        }),
        now,
        now + command.timeMs!,
        "reserved",
        randomUUID() + randomUUID(),
      );
    const row = this.db
      .prepare("SELECT * FROM launches WHERE project=? AND request=?")
      .get(project.identity, command.requestId!) as Row;
    requireValue(row.hash === hash, "CONFLICT");
    return {
      launch: row.launch,
      run: row.run ?? undefined,
      requestId: row.request,
      state: row.state,
      deadline: row.deadline,
      created: Number(result.changes) === 1,
    };
  }
  row(id: string) {
    const row = this.db
      .prepare("SELECT * FROM launches WHERE launch=? OR run=?")
      .get(id, id) as Row | undefined;
    requireValue(row, "NOT_FOUND");
    return row;
  }
  hasLaunch(project: string, request: string) {
    return !!this.db.prepare("SELECT 1 FROM launches WHERE project=? AND request=?").get(project, request);
  }
  rows(project: string) {
    return this.db
      .prepare("SELECT * FROM launches WHERE project=? ORDER BY created DESC")
      .all(project) as Row[];
  }
  claim(id: string, pid: number) {
    return (
      Number(
        this.db
          .prepare(
            "UPDATE launches SET pid=?,state='starting' WHERE launch=? AND state IN ('reserved','closing') AND pid IS NULL",
          )
          .run(pid, id).changes,
      ) === 1
    );
  }
  requestClose(id: string, request?: string) {
    if (request)
      this.db
        .prepare("INSERT OR IGNORE INTO close_requests VALUES(?,?)")
        .run(id, request);
    this.db
      .prepare(
        "UPDATE launches SET state='closing' WHERE launch=? AND state <> 'closed'",
      )
      .run(id);
  }
  closeRequest(id: string) {
    return (this.db.prepare("SELECT request FROM close_requests WHERE launch=? ORDER BY rowid").all(id) as Array<{ request: string }>).map((row) => row.request);
  }
  finishClose(id: string, result: unknown) {
    for (const request of this.closeRequest(id)) this.finish(id, request, result);
  }
  closeReserved(id: string, request: string) {
    const row = this.row(id);
    const command = JSON.parse(row.config) as Command;
    const view = {
      protocol: 1,
      launch: row.launch,
      projectMode: command.workspace ?? "borrowed",
      status: "closed",
      createdAt: row.created,
      deadline: row.deadline,
      revision: 0,
      goal: command.goal,
      members: [],
      counts: { starting: 0, active: 0, waiting: 0, blocked: 0, stopped: 0 },
      remainingMs: Math.max(0, row.deadline - Date.now()),
      sequence: 1,
      changes: [{ sequence: 1, kind: "close.requested", at: Date.now() }],
      progress: "closed",
      usage: { inputTokens: null, outputTokens: null, cost: null },
      reason: "cancelled",
    };
    const closed = this.db
      .prepare("UPDATE launches SET state='closed',view=? WHERE launch=? AND pid IS NULL")
      .run(JSON.stringify(view), id);
    this.requestClose(id, request);
    if (Number(closed.changes) === 1)
      this.finish(id, request, { status: "confirmed", result: view });
  }
  isClosing(id: string) {
    return !!this.db
      .prepare("SELECT 1 FROM launches WHERE launch=? AND state='closing'")
      .get(id);
  }
  endpoint(id: string, port: number) {
    this.db
      .prepare("UPDATE launches SET port=? WHERE launch=? AND pid=?")
      .run(port, id, process.pid);
  }
  update(id: string, view: View) {
    this.db
      .prepare(
        "UPDATE launches SET view=?,run=?,state=CASE WHEN state='closing' AND ? NOT IN ('closed','unreachable') THEN 'closing' ELSE ? END WHERE launch=? AND pid=?",
      )
      .run(
        JSON.stringify(view),
        view.run ?? null,
        view.status,
        view.status,
        id,
        process.pid,
      );
  }
  failLaunch(id: string) {
    this.db
      .prepare(
        "UPDATE launches SET state='unreachable' WHERE launch=? AND state='reserved'",
      )
      .run(id);
  }
  command(id: string, command: Command, admit = true) {
    const hash = digest({ ...command, client: undefined, cursor: undefined });
    const old = this.db
      .prepare("SELECT * FROM commands WHERE launch=? AND request=?")
      .get(id, command.requestId!) as
      | { hash: string; state: string; result: string }
      | undefined;
    if (old) {
      requireValue(old.hash === hash, "CONFLICT");
      return {
        existing: true,
        state: old.state,
        result: old.result ? JSON.parse(old.result) : undefined,
      };
    }
    if (!admit) return { existing: false, state: "unknown", result: undefined };
    this.db
      .prepare("INSERT INTO commands VALUES(?,?,?,'pending',NULL)")
      .run(id, command.requestId!, hash);
    return { existing: false, state: "pending", result: undefined };
  }
  finish(id: string, request: string, result: unknown) {
    this.db
      .prepare(
        "UPDATE commands SET state='confirmed',result=? WHERE launch=? AND request=?",
      )
      .run(JSON.stringify(result), id, request);
  }
  cursor(id: string, client: string) {
    return (
      this.db
        .prepare("SELECT sequence FROM cursors WHERE launch=? AND client=?")
        .get(id, client) as { sequence: number } | undefined
    )?.sequence;
  }
  saveCursor(id: string, client: string, sequence: number) {
    this.db
      .prepare(
        "INSERT INTO cursors VALUES(?,?,?) ON CONFLICT(launch,client) DO UPDATE SET sequence=excluded.sequence",
      )
      .run(id, client, sequence);
  }
  files(id: string) {
    const root = privateRoot(join(this.root, id));
    return {
      root,
      snapshot: join(root, "view.json"),
      record: join(root, "record.json"),
    };
  }
  persist(path: string, value: unknown) {
    const tmp = path + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  }
}
