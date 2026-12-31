import { darwinWorktree } from "../../../src/environments/local.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../../../scripts/", import.meta.url));
for (const workspace of ["borrowed", "managed"]) {
  test(`Bundled script reconnects and retains ${workspace} edits`, { skip: process.platform !== "linux" }, async t => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "leaf-")));
    const cwd = join(base, "project");
    mkdirSync(cwd);
    const env = { HOME: base, PATH: "/usr/bin:/bin", ANYSWARM_CONTROL_ROOT: join(base, "control") };
    execFileSync("git", ["init", "-q"], { cwd, env });
    writeFileSync(join(cwd, "seed"), "original");
    const call = (action: string, input: object = {}) => JSON.parse(execFileSync(process.execPath,
      [join(scripts, "anyswarm.js"), "swarm", action, "--json", JSON.stringify(input)],
      { cwd, env, encoding: "utf8", timeout: 5000 }).toString());
    const start = { workspace, requestId: "same", goal: "test", count: 1, timeMs: 30000,
      backend: "script", deployment: join(scripts, "swarm-fixture.js") };
    let run = "";
    t.after(() => {
      if (run) call("close", { run });
      if (!run) rmSync(base, { recursive: true, force: true });
    });
    run = call("start", start).launch;
    const retry = call("start", start);
    assert.equal(retry.launch, run);
    assert.equal(retry.created, false);
    async function wait(predicate: (view: any) => boolean) {
      const end = Date.now() + 7000;
      let view;
      do {
        view = call("inspect", { run });
        if (predicate(view)) return view;
        await pause(50);
      } while (Date.now() < end && view.status !== "closed");
      assert.fail(JSON.stringify(view));
    }
    const initial = await wait(v => v.counts?.waiting === 1);
    const dir = initial.resultDirectory;
    assert.equal(dir === cwd, workspace === "borrowed");
    assert.equal(readFileSync(join(dir, "seed"), "utf8"), "original");
    writeFileSync(join(dir, "edit"), "keep");
    const send = { run, requestId: "edit", message: "again", expectedRevision: 0 };
    call("send", send);
    await wait(v => v.members[0]?.confirmedRevision === 1 && v.counts.waiting === 1);
    assert.equal(call("send", send).status, "confirmed");
    assert.equal(readFileSync(join(dir, "proof"), "utf8").trim().split("\n").length, 2);
    call("send", { run, requestId: "hold", member: initial.members[0].id, message: "BLOCK" });
    const busy = await wait(v => v.counts.active === 1 && v.members[0].activation);
    const interrupt = { run, requestId: "interrupt", member: initial.members[0].id,
      expectedTurnId: busy.members[0].activation };
    call("interrupt", interrupt);
    await wait(v => v.counts.active === 0);
    const interrupted = call("interrupt", interrupt);
    assert.equal(interrupted.status, "confirmed");
    assert.equal(interrupted.result.error, undefined);
    assert.equal(readFileSync(join(dir, "proof"), "utf8").trim().split("\n").length, 2);
    call("stop", { run, member: initial.members[0].id });
    await wait(v => v.counts.stopped === 1);
    call("spawn", { run, count: 1 });
    const rejoined = await wait(v => v.members.length === 2 && v.counts.waiting === 1);
    assert.equal(rejoined.resultDirectory, dir);
    assert.equal(readFileSync(join(dir, "proof"), "utf8").trim().split("\n").length, 3);
    call("close", { run });
    const final = await wait(v => v.status === "closed");
    assert.equal(final.report.resources, "released");
    assert.equal(readFileSync(join(dir, "edit"), "utf8"), "keep");
    run = "";
  });
}

test("Darwin workspace refuses general commands even with an active lease", {
  skip: process.platform !== "darwin",
}, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "controlled-lease-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const environment = darwinWorktree({ root });
  const agent = { kind: "agent" as const, run: "run", id: "member", generation: 1 };
  const request = { requestId: "lease" };
  const signal = new AbortController().signal;
  const lease = await environment.provider.allocate(agent, request, signal);
  const result = await environment.execute(lease, { command: "/usr/bin/true" },
    { input: "", signal, async onLine() {} });
  assert.equal(result, "failed");
  assert.equal(await environment.provider.release(lease, request), "released");
});
