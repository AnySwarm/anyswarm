import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { setup } from "./fixture.js";

test(
  "CLI discovery crosses to MCP from subdirectories; reverse launch needs no model",
  { timeout: 20000 },
  async (t) => {
    const h = setup(t);
    await h.start();
    const first = await h.wait((v) => v.counts?.waiting === 1);
    const sub = join(h.cwd, "sub");
    mkdirSync(sub);
    const { rpc, tool } = h.mcp(sub);
    await rpc.request("initialize", {});
    const tools: any = await rpc.request("tools/list", {});
    assert.equal(tools.tools.length, 9);
    const seen = await tool("inspect", { run: first.launch });
    assert.equal(seen.run, first.run);
    assert.equal(seen.deadline, first.deadline);
    assert.equal(seen.members[0].session, first.members[0].session);
    await tool("close", { run: first.launch, requestId: "mcp-close" });
    await h.wait((v) => v.status === "closed");
    const second = await tool("create", {
      requestId: "mcp-create",
      goal: "open team",
      timeMs: 5000,
      count: 0,
    });
    h.setLaunch(second.launch);
    const fromCli = await h.wait((v) => v.status === "open");
    assert.equal(fromCli.launch, second.launch);
    assert.equal(fromCli.members.length, 0);
    await h.call("close", { run: second.launch, requestId: "close-empty" });
    const closed = await h.wait((view) => view.status === "closed");
    assert.equal(closed.report.usage.activations, 0);
    h.assertNoNativeClient();
  },
);

test(
  "preparation is observable and cancellable during a real 30-second startup delay",
  { timeout: 10000 },
  async (t) => {
    const h = setup(t);
    await h.start({ goal: "STARTUP_DELAY" });
    await h.wait((v) => v.status === "starting");
    const started = performance.now();
    await h.call("close", { requestId: "cancel-preparation" });
    const done = await h.wait((v) => v.status === "closed");
    assert.ok(performance.now() - started < 2000);
    assert.equal(done.reason, "cancelled");
    assert.equal(done.run, undefined);
  },
);

test(
  "close admitted before deployment registers its abort listener still cancels preparation",
  { timeout: 10000 },
  async (t) => {
    const h = setup(t);
    const launch = await h.start({ goal: "STARTUP_DELAY" });
    const receipt = await h.call("close", { requestId: "early-close" });
    assert.ok(["pending", "confirmed"].includes(receipt.status ?? receipt.result?.status));
    const second = await h.call("close", { requestId: "second-close" });
    assert.ok(["pending", "confirmed"].includes(second.status ?? second.result?.status));
    h.setLaunch(launch.launch);
    const final = await h.wait((v) => v.status === "closed", 20000);
    assert.equal(final.reason, "cancelled");
    assert.equal(final.run, undefined);
    const retry = await h.call("close", { requestId: "early-close" });
    assert.equal(retry.status, "confirmed");
    assert.equal(retry.result.status, "confirmed");
    const secondRetry = await h.call("close", { requestId: "second-close" });
    assert.equal(secondRetry.status, "confirmed");
    assert.equal(secondRetry.result.status, "confirmed");
    const { rpc, tool } = h.mcp();
    await rpc.request("initialize", {});
    const mcpRetry = await tool("close", {
      requestId: "early-close",
    });
    assert.equal(mcpRetry.status, "confirmed");
    assert.equal(mcpRetry.result.status, "confirmed");
    await assert.rejects(
      h.call("close", { requestId: "early-close", message: "changed" }),
    );
  },
);

test(
  "scope redirect fences busy and queued work, retires writer, then replaces it",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    await h.start({ goal: "BLOCK" });
    const busy = await h.wait(
      (v) => v.counts?.active === 1 && v.members[0].session,
    );
    const old = busy.members[0];
    await h.call("send", {
      requestId: "obsolete",
      member: old.id,
      message: "obsolete queued work",
    });
    await pause(100);
    await h.call("send", {
      requestId: "redirect",
      message: "new scope",
      redirect: true,
      expectedRevision: 0,
    });
    const next = await h.wait(
      (v) =>
        v.revision === 1 && v.members.length === 2 && v.counts.waiting === 1,
    );
    assert.equal(next.members[0].status, "stopped");
    assert.equal(next.members[1].confirmedRevision, 1);
    const proof = readFileSync(join(h.cwd, "proof"), "utf8");
    assert.equal(proof.includes(old.id), false);
    assert.equal(proof.trim(), next.members[1].id);
    const interrupted = await h.call("interrupt", {
      requestId: "stale",
      member: old.id,
      expectedTurnId: old.activation,
    });
    await pause(100);
    const retry = await h.call("interrupt", {
      requestId: "stale",
      member: old.id,
      expectedTurnId: old.activation,
    });
    assert.equal(retry.status, "confirmed");
    assert.equal(interrupted.status, "pending");
  },
);


test(
  "confirmed interrupt keeps an abort-induced executor failure cancelled",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    await h.start({ goal: "BLOCK" });
    const busy = await h.wait((v) => v.counts?.active === 1 && v.members[0].activation);
    const member = busy.members[0];
    const receipt = await h.call("interrupt", {
      requestId: "interrupt-block",
      member: member.id,
      expectedTurnId: member.activation,
    });
    assert.equal(receipt.status, "pending");
    const stopped = await h.wait((v) => v.members[0].outcome === "cancelled");
    assert.equal(stopped.members[0].status, "idle");
    assert.notEqual(stopped.reason, "MEMBER_FAILED");
    const retry = await h.call("interrupt", {
      requestId: "interrupt-block",
      member: member.id,
      expectedTurnId: member.activation,
    });
    assert.equal(retry.status, "confirmed");
  },
);


test(
  "dirty files, concurrent user edits, zero members and a new join preserve one borrowed tree",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    writeFileSync(join(h.cwd, "dirty"), "initial user edit");
    writeFileSync(join(h.cwd, "untracked"), "keep");
    await h.start();
    let view = await h.wait((v) => v.counts?.waiting === 1);
    writeFileSync(join(h.cwd, "dirty"), "concurrent user edit");
    await h.call("stop", { member: view.members[0].id });
    view = await h.wait((v) => v.counts.stopped === 1);
    await h.call("spawn", { count: 1 });
    view = await h.wait(
      (v) => v.members.length === 2 && v.counts.waiting === 1,
    );
    assert.equal(view.resultDirectory, h.cwd);
    assert.equal(
      readFileSync(join(h.cwd, "dirty"), "utf8"),
      "concurrent user edit",
    );
    assert.equal(readFileSync(join(h.cwd, "untracked"), "utf8"), "keep");
  },
);

test(
  "managed launch imports once, preserves the original and retains the result project",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    writeFileSync(join(h.cwd, "source"), "user source");
    await h.start({ workspace: "managed" });
    const view = await h.wait((v) => v.counts?.waiting === 1);
    assert.notEqual(view.resultDirectory, h.cwd);
    assert.equal(
      readFileSync(join(view.resultDirectory, "source"), "utf8"),
      "user source",
    );
    assert.equal(existsSync(join(h.cwd, "proof")), false);
    writeFileSync(join(view.resultDirectory, "result"), "retained");
    await h.call("close");
    await h.wait((v) => v.status === "closed");
    assert.equal(
      readFileSync(join(view.resultDirectory, "result"), "utf8"),
      "retained",
    );
  },
);

test(
  "owner loss leaves a read-only snapshot and never replays unknown mutations",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    const launch = await h.start();
    const view = await h.wait((v) => v.counts?.waiting === 1);
    const db = new DatabaseSync(join(h.state, "control.sqlite"));
    const row = db
      .prepare("SELECT pid FROM launches WHERE launch=?")
      .get(launch.launch) as any;
    db.close();
    process.kill(row.pid, "SIGKILL");
    await pause(100);
    const offline = await h.call("inspect");
    assert.equal(offline.status, "unreachable");
    assert.equal(offline.readOnly, true);
    assert.equal(offline.run, view.run);
    await assert.rejects(
      h.call("send", { requestId: "lost", message: "never replay" }),
    );
    assert.equal(
      readFileSync(join(h.cwd, "proof"), "utf8").trim().split("\n").length,
      1,
    );
  },
);

test(
  "sibling worktrees are distinct and multiple launches require a choice",
  { timeout: 20000 },
  async (t) => {
    const h = setup(t);
    await h.start();
    await h.wait((v) => v.status === "open");
    const sibling = join(h.root, "sibling");
    mkdirSync(sibling);
    execFileSync("git", ["init", "--quiet", sibling]);
    const empty = await h.call("list", {}, sibling);
    assert.equal(empty.runs.length, 0);
    const second = await h.call("create", {
      requestId: "empty",
      goal: "second",
      timeMs: 3000,
    });
    await assert.rejects(h.call("inspect"));
    await h.call("close", { run: second.launch });
  },
);

test(
  "expiry and close fence late preparation even when a deployment ignores abort",
  { timeout: 12000 },
  async (t) => {
    for (const close of [false, true]) {
      const h = setup(t);
      await h.start({
        goal: "SLOW_UNCOOPERATIVE",
        timeMs: close ? 10000 : 300,
      });
      if (close) {
        await h.wait((v) => v.status === "starting");
        await h.call("close", { requestId: "early-close" });
      }
      const final = await h.wait((v) => v.status === "closed");
      assert.equal(final.run, undefined);
      assert.equal(final.reason, close ? "cancelled" : "expired");
      assert.equal(
        (await import("node:fs"))
          .readdirSync(h.cwd)
          .some((name) => name.startsWith(".anyswarm-goal-")),
        false,
      );
    }
  },
);

test(
  "failed turns block continued work and require an owner instruction",
  { timeout: 10000 },
  async (t) => {
    const h = setup(t);
    await h.start({ goal: "FAIL_ALWAYS", continue: true });
    const failed = await h.wait((v) => v.counts?.blocked === 1);
    assert.equal(failed.reason, "MEMBER_FAILED");
    const sequence = failed.sequence;
    await pause(500);
    const idle = await h.call("inspect");
    assert.equal(idle.members[0].outcome, "failed");
    assert.equal(idle.sequence, sequence);
    assert.equal(idle.progress, "blocked");
  },
);

test(
  "post-exit mutation retries use persisted arguments and reject changed payloads",
  { timeout: 10000 },
  async (t) => {
    const h = setup(t);
    const start = await h.start();
    await h.wait((v) => v.counts?.waiting === 1);
    await h.call("close", { requestId: "final-close" });
    await h.wait((v) => v.status === "closed");
    await pause(1300);
    const retry = await h.call("close", { requestId: "final-close" });
    assert.equal(retry.status, "confirmed");
    await assert.rejects(
      h.call("close", { requestId: "final-close", message: "different" }),
    );
    const same = await h.call("start", {
      requestId: "launch",
      goal: "fix",
      timeMs: 30000,
      count: 1,
      maxAgents: 6,
      maxConcurrent: 4,
      backend: "script",
      deployment: (await import("./fixture.js")).fixture,
      client: "other-transport",
    });
    assert.equal(same.launch, start.launch);
    assert.equal(same.created, false);
  },
);

test(
  "read-only owner never writes a goal artifact and recorder failure stops dispatch",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    const receipt = await h.start({ permission: "read-only" });
    await h.wait((v) => v.counts?.waiting === 1);
    assert.equal(
      (await import("node:fs"))
        .readdirSync(h.cwd)
        .some((name) => name.startsWith(".anyswarm-goal-")),
      false,
    );
    const file = join(h.state, receipt.launch, "view.json");
    (await import("node:fs")).rmSync(file);
    mkdirSync(file);
    const failed = await h.wait((v) => v.status === "closed");
    assert.equal(failed.reason, "RECORDING_FAILED");
    assert.equal(failed.report.resources, "released");
  },
);

test(
  "an endpoint mismatch receives no task data and cannot cause replay",
  { timeout: 10000 },
  async (t) => {
    const h = setup(t);
    const launch = await h.start();
    await h.wait((v) => v.counts?.waiting === 1);
    const { createServer } = await import("node:http");
    const { once } = await import("node:events");
    let posted = false;
    const fake = createServer((req, res) => {
      posted ||= req.method === "POST";
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          protocol: 1,
          launch: launch.launch,
          proof: "wrong",
        }),
      );
    });
    fake.listen(0, "127.0.0.1");
    await once(fake, "listening");
    t.after(() => {
      fake.closeAllConnections();
      fake.close();
    });
    const db = new DatabaseSync(join(h.state, "control.sqlite"));
    const row = db
      .prepare("SELECT port FROM launches WHERE launch=?")
      .get(launch.launch) as any;
    const port = (fake.address() as any).port;
    db.prepare("UPDATE launches SET port=? WHERE launch=?").run(
      port,
      launch.launch,
    );
    try {
      await assert.rejects(h.call("send", { message: "private task" }));
      assert.equal(posted, false);
      const offline = await h.call("inspect");
      assert.equal(offline.status, "unreachable");
    } finally {
      db.prepare("UPDATE launches SET port=? WHERE launch=?").run(
        row.port,
        launch.launch,
      );
      db.close();
    }
  },
);

test(
  "unknown writers block every replacement and future spawn until explicit safe retirement",
  { timeout: 25000 },
  async (t) => {
    const h = setup(t);
    const deployment = join(h.root, "uncertain.mjs");
    const source = (await import("./fixture.js")).fixture;
    writeFileSync(
      deployment,
      `import {profile as base} from ${JSON.stringify(new URL("file://" + source).href)};import {existsSync} from 'node:fs';export function profile(c){const environment={...c.environment,stop:lease=>existsSync(${JSON.stringify(join(h.cwd, "allow-stop"))})?c.environment.stop(lease):Promise.resolve('unknown')};return base({...c,environment});}`,
    );
    await h.start({ goal: "BLOCK", deployment, count: 2 });
    const initial = await h.wait(
      (v) => v.counts?.active === 2 && v.members.every((m: any) => m.session),
    );
    await h.call("send", {
      message: "new scope",
      redirect: true,
      expectedRevision: 0,
    });
    try {
      const blocked = await h.wait((v) => v.report?.resources === "pending");
      assert.equal(blocked.members.length, 2);
      assert.ok(
        blocked.members.every((member: any) => member.status === "unknown"),
      );
      await h.call("spawn", { requestId: "unsafe-add", count: 1 });
      await pause(200);
      const receipt = await h.call("spawn", {
        requestId: "unsafe-add",
        count: 1,
      });
      assert.equal(receipt.result.error, "CLOSING");
      assert.equal((await h.call("inspect")).members.length, 2);
    } finally {
      writeFileSync(
        join(h.cwd, "allow-stop"),
        "approved independent writer observation",
      );
      await h.call("close", { requestId: "reconcile-safe" });
      const released = await h.wait((v) => v.status === "closed");
      assert.equal(released.report.resources, "released");
      assert.equal(released.counts.stopped, 2);
      assert.notEqual(released.reason, "WRITERS_UNCERTAIN");
      assert.notEqual(released.handoff.reason, "WRITERS_UNCERTAIN");
    }
  },
);

test(
  "redirect fences Host-queued peers before a slow active writer releases its permit",
  { timeout: 15000 },
  async (t) => {
    const h = setup(t);
    await h.start({ goal: "BLOCK", count: 3, maxConcurrent: 1 });
    const first = await h.wait(
      (view) =>
        view.members.length === 3 &&
        view.members[0].session &&
        view.members.slice(1).every((member: any) => !member.session),
    );
    assert.equal(first.counts.active, 1);
    assert.equal(first.counts.waiting, 2);
    await h.call("send", {
      requestId: "fence-all",
      redirect: true,
      expectedRevision: 0,
      message: "replacement scope",
    });
    const final = await h.wait(
      (view) =>
        view.members.length === 6 &&
        view.counts.waiting === 3 &&
        view.members
          .slice(3)
          .every((member: any) => member.confirmedRevision === 1),
    );
    assert.ok(
      final.members
        .slice(0, 3)
        .every((member: any) => member.status === "stopped"),
    );
    const proof = readFileSync(join(h.cwd, "proof"), "utf8");
    for (const old of first.members)
      assert.equal(proof.includes(old.id), false);
  },
);

test(
  "CLI and MCP race one identical empty managed launch across client identities",
  { timeout: 12000 },
  async (t) => {
    const h = setup(t),
      { rpc, tool } = h.mcp();
    await rpc.request("initialize", {});
    const args = {
      requestId: "cross-transport-launch",
      goal: "prepare once",
      timeMs: 10000,
      workspace: "managed",
      count: 0,
    };
    const [cli, mcp] = await Promise.all([
      h.call("create", args),
      tool("create", args),
    ]);
    h.setLaunch(cli.launch);
    assert.equal(cli.launch, mcp.launch);
    assert.equal(Number(cli.created) + Number(mcp.created), 1);
    const view = await h.wait((value) => value.status === "open");
    const projects = (await import("node:fs"))
      .readdirSync(join(h.state, cli.launch, "projects"))
      .filter((name) => !name.startsWith("."));
    assert.equal(projects.length, 1);
    assert.equal(view.members.length, 0);
    const conflict = await tool("create", {
      ...args,
      goal: "changed under same key",
    });
    assert.equal(conflict.error, "CONFLICT");
    assert.equal((await h.call("list")).runs.length, 1);
    await tool("close", { run: cli.launch, requestId: "close-empty-race" });
    const closed = await h.wait((view) => view.status === "closed");
    assert.equal(closed.report.usage.activations, 0);
    h.assertNoNativeClient();
  },
);
