import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
const exec = promisify(execFile);
const cli = fileURLToPath(
  new URL("../../../scripts/anyswarm.js", import.meta.url),
);
const fixture = fileURLToPath(new URL("./script.js", import.meta.url));
test(
  "a detached owner accepts later clients and deduplicates starts before process creation",
  { timeout: 20000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), "live-control-")),
      cwd = join(base, "project"),
      state = join(base, "control");
    mkdirSync(cwd);
    const env = { ...process.env, ANYSWARM_CONTROL_ROOT: state };
    const call = async (action: string, value: object = {}) =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              cli,
              "swarm",
              action,
              "--json",
              JSON.stringify(value),
              "--cwd",
              cwd,
            ],
            { env, timeout: 5000 },
          )
        ).stdout,
      );
    const start = {
      requestId: "same",
      goal: "fix",
      timeMs: 15000,
      count: 2,
      maxAgents: 6,
      maxConcurrent: 2,
      backend: "script",
      deployment: fixture,
    };
    let launch = "";
    t.after(async () => {
      if (launch) await call("close", { run: launch }).catch(() => {});
      await pause(500);
      rmSync(base, { recursive: true, force: true });
    });
    const [a, b] = await Promise.all([
      call("start", start),
      call("start", start),
    ]);
    assert.equal(a.launch, b.launch);
    launch = a.launch;
    assert.equal(Number(a.created) + Number(b.created), 1);
    await assert.rejects(call("start", { ...start, goal: "other" }));
    async function wait(predicate: (x: any) => boolean) {
      let last;
      const end = Date.now() + 7000;
      while (Date.now() < end) {
        last = await call("inspect", { run: launch });
        if (predicate(last)) return last;
        await pause(50);
      }
      assert.fail(JSON.stringify(last));
    }
    const live = await wait((x) => x.counts?.waiting === 2);
    assert.ok(live.run);
    assert.equal(live.status, "open");
    assert.equal(
      readFileSync(join(cwd, "proof"), "utf8").trim().split("\n").length,
      2,
    );
    const receipt = await call("send", {
      requestId: "update",
      run: launch,
      message: "changed",
      expectedRevision: 0,
    });
    assert.equal(receipt.status, "pending");
    const updated = await wait(
      (x) =>
        x.revision === 1 &&
        x.members.every((m: any) => m.confirmedRevision === 1),
    );
    assert.equal(updated.members.length, 2);
    assert.equal(
      readFileSync(join(cwd, "proof"), "utf8").trim().split("\n").length,
      4,
    );
    const retry = await call("send", {
      requestId: "update",
      run: launch,
      message: "changed",
      expectedRevision: 0,
    });
    assert.equal(retry.status, "confirmed");
    await call("close", { run: launch });
    const final = await wait((x) => x.status === "closed");
    assert.equal(final.report.resources, "released");
  },
);
