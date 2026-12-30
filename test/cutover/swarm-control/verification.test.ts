import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewWork } from "../../../src/cli/swarm/verification.js";
import { setup, fixture } from "./fixture.js";

test("default continuation distinguishes remaining, blockers and unverified completion", async (t) => {
  const h = setup(t),
    member = (name: string) => ({
      id: name,
      name,
      status: "idle" as const,
      revision: 0,
    }),
    members = [member("peer-0"), member("peer-1")];
  writeFileSync(
    join(h.cwd, "SWARM-EVIDENCE.md"),
    "## Remaining\n- peer-1: recheck the second regression\n",
  );
  const remaining = await reviewWork(h.cwd, members, "continue");
  assert.equal(remaining.state, "remaining");
  assert.deepEqual(
    remaining.tasks.map((task) => task.member),
    ["peer-1"],
  );
  writeFileSync(
    join(h.cwd, "SWARM-EVIDENCE.md"),
    "## Blockers\nMissing approved dataset\n## Remaining\nMore work\n",
  );
  const blocked = await reviewWork(h.cwd, members, "continue");
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.tasks.length, 0);
  writeFileSync(
    join(h.cwd, "SWARM-EVIDENCE.md"),
    "Verified: all tests passed (reported by member)",
  );
  const claimed = await reviewWork(h.cwd, members, "continue");
  assert.equal(claimed.state, "blocked");
  assert.equal(claimed.reason, "OWNER_VERIFICATION_REQUIRED");
});

test("author verification requires successful named checks on unchanged inputs", async (t) => {
  const h = setup(t);
  writeFileSync(join(h.cwd, "source"), "stable");
  const passed = await reviewWork(h.cwd, [], "handoff", async () => ({
    state: "verified",
    tasks: [],
    checks: [{ name: "independent regression", exitCode: 0 }],
  }));
  assert.equal(passed.state, "verified");
  assert.equal(
    passed.checks.find((check) => check.name === "independent regression")
      ?.exitCode,
    0,
  );
  const failed = await reviewWork(h.cwd, [], "handoff", async () => ({
    state: "verified",
    tasks: [],
    checks: [{ name: "independent regression", exitCode: 1 }],
  }));
  assert.equal(failed.state, "blocked");
  const stale = await reviewWork(h.cwd, [], "handoff", async () => {
    writeFileSync(join(h.cwd, "source"), "changed during test");
    return {
      state: "verified",
      tasks: [],
      checks: [{ name: "independent regression", exitCode: 0 }],
    };
  });
  assert.equal(stale.state, "blocked");
  assert.equal(stale.reason, "EVIDENCE_STALE");
  assert.ok(stale.checks.every((check) => check.stale));
});

test(
  "a trusted checker continues only the selected peer and completes with an exact handoff check",
  { timeout: 10000 },
  async (t) => {
    for (const workspace of ["borrowed", "managed"]) {
      const h = setup(t),
        deployment = join(h.root, "verified.mjs");
      writeFileSync(
        deployment,
        `export {profile} from ${JSON.stringify(new URL("file://" + fixture).href)};import {readFileSync} from 'node:fs';import {join} from 'node:path';import {spawnSync} from 'node:child_process';export async function review({directory,members}){const rows=readFileSync(join(directory,'proof'),'utf8').trim().split('\\n');const second=members.find(m=>m.name==='peer-1');const passed=rows.length===3&&rows.filter(id=>id===second.id).length===2;const check=spawnSync(process.execPath,['-e','process.exit('+Number(!passed)+')']);return {state:passed?'verified':'remaining',tasks:passed?[]:[{member:second.id,message:'Recheck the one remaining item'}],checks:[{name:'independent directed-followup checker',exitCode:check.status}]};}`,
      );
      await h.start({ continue: true, count: 2, deployment, workspace });
      const final = await h.wait((view) => view.status === "closed");
      assert.equal(final.report.outcome, "completed");
      assert.equal(final.reason, "VERIFIED");
      const rows = readFileSync(join(final.resultDirectory, "proof"), "utf8")
        .trim()
        .split("\n");
      assert.equal(rows.length, 3);
      assert.equal(
        final.handoff.checks.find(
          (check: any) =>
            check.name === "independent directed-followup checker",
        ).exitCode,
        0,
      );
      assert.equal(final.handoff.state, "verified");
      if (workspace === "managed") {
        assert.equal(
          final.handoff.checks.find((check: any) => check.scope === "git")
            .status,
          "unavailable",
        );
        assert.equal(final.tree.current.scope, "source-files");
      }
    }
  },
);

test("evidence readers reject FIFOs, external symlinks and oversized files before reading", async (t) => {
  const h = setup(t),
    file = join(h.cwd, "SWARM-EVIDENCE.md"),
    { execFileSync } = await import("node:child_process"),
    fs = await import("node:fs");
  execFileSync("mkfifo", [file]);
  let started = performance.now();
  let review = await reviewWork(h.cwd, [], "continue");
  assert.ok(performance.now() - started < 1000);
  assert.equal(review.evidenceSha256, "none");
  fs.rmSync(file);
  const outside = join(h.root, "outside");
  writeFileSync(outside, "Remaining: secret outside project");
  fs.symlinkSync(outside, file);
  review = await reviewWork(h.cwd, [], "continue");
  assert.equal(review.evidenceSha256, "none");
  fs.rmSync(file);
  const fd = fs.openSync(file, "w");
  fs.ftruncateSync(fd, 1024 * 1024 * 1024);
  fs.closeSync(fd);
  review = await reviewWork(h.cwd, [], "continue");
  assert.equal(review.evidenceSha256, "none");
  assert.ok(review.checks.every((check) => check.stale));
});

test("managed evidence never adopts Git metadata from an unrelated outer checkout", async (t) => {
  const h = setup(t),
    fs = await import("node:fs"),
    directory = join(h.cwd, "nested", "data");
  fs.mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "source"), "managed input");
  writeFileSync(join(h.cwd, "outer-only"), "outer private change");
  const review = await reviewWork(directory, [], "handoff", async () => {
    writeFileSync(join(h.cwd, "outer-only"), "outer edit during check");
    return {
      state: "verified",
      tasks: [],
      checks: [{ name: "managed check", exitCode: 0 }],
    };
  });
  assert.equal(review.state, "verified");
  assert.equal(
    review.checks.find((check) => check.scope === "git")?.status,
    "unavailable",
  );
  const { treeEvidence } = await import("../../../src/cli/swarm/evidence.js");
  const tree = treeEvidence(directory);
  assert.equal(tree.scope, "source-files");
  assert.deepEqual(
    tree.files.map((file) => file.path),
    ["source"],
  );
});

test("handoff binds passing checks to the clean revision actually tested", async (t) => {
  const { cwd } = setup(t);
  const { execFileSync } = await import("node:child_process");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  const file = join(cwd, "source");
  const commit = (value: string) => {
    writeFileSync(file, value);
    git("add", "source");
    git("commit", "-qm", value);
    return git("rev-parse", "HEAD");
  };
  const a = commit("pass"),
    b = commit("fail");
  git("switch", "-q", "--detach", a);
  const check = (during?: () => void) =>
    reviewWork(cwd, [], "handoff", async () => {
      const exitCode = readFileSync(file, "utf8") === "pass" ? 0 : 1;
      during?.();
      return {
        state: "verified",
        tasks: [],
        checks: [{ name: "source equals pass", exitCode }],
      };
    });
  const stable = await check();
  assert.equal(stable.state, "verified");
  assert.ok(stable.checks.every((c) => !c.stale));
  const changed = await check(() => git("switch", "-q", "--detach", b));
  assert.equal(changed.state, "blocked");
  assert.equal(changed.reason, "EVIDENCE_STALE");
  assert.ok(changed.checks.every((c) => c.stale));
  assert.equal(changed.inputSha256, stable.inputSha256);
  const rerun = await check();
  assert.notEqual(rerun.inputSha256, stable.inputSha256);
  assert.equal(rerun.state, "blocked");
  assert.equal(rerun.checks.at(-1)?.exitCode, 1);
  assert.equal(rerun.checks.at(-1)?.stale, false);
  writeFileSync(file, "pass");
  assert.equal((await check()).state, "verified");
  assert.equal(
    (await check(() => writeFileSync(file, "fail"))).reason,
    "EVIDENCE_STALE",
  );
});

test("handoff refuses to verify when the project Git identity is unreadable", async (t) => {
  const { cwd } = setup(t);
  writeFileSync(join(cwd, ".git", "HEAD"), "invalid head\n");
  const result = await reviewWork(cwd, [], "handoff", async () => ({
    state: "verified",
    tasks: [],
    checks: [{ name: "build", exitCode: 0 }],
  }));
  assert.equal(result.state, "blocked");
  assert.equal(result.reason, "EVIDENCE_STALE");
  assert.ok(result.checks.every((c) => c.stale));
});
