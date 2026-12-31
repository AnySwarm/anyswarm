import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlStore, projectIdentity } from "../../../src/cli/swarm/store.js";

test("launch receipts reserve one original deadline before a process exists", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "control-store-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  const store = new ControlStore(join(base, "control"));
  const id = projectIdentity(project);
  const request = {
    action: "start" as const,
    requestId: "same",
    goal: "fix",
    timeMs: 10000,
    count: 1,
    maxAgents: 4,
    maxConcurrent: 2,
    backend: "script" as const,
  };
  const one = store.reserve(id, request);
  const two = new ControlStore(join(base, "control")).reserve(id, request);
  assert.equal(one.launch, two.launch);
  assert.equal(one.deadline, two.deadline);
  assert.equal(two.created, false);
  assert.throws(() => store.reserve(id, { ...request, goal: "other" }), {
    code: "CONFLICT",
  });
  assert.equal(one.run, undefined);
});

test("project request history preserves the original receipt after a later reservation", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "control-history-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const project = projectIdentity(cwd);
  const store = new ControlStore(join(base, "control"));
  t.after(() => store.close());
  const a = { action: "start" as const, requestId: "a", goal: "first", timeMs: 10000 };
  assert.equal(store.hasLaunch(project.identity, "a"), false);
  const first = store.reserve(project, a);
  const second = store.reserve(project, { ...a, requestId: "b" });
  const snapshot = store.row(second.launch);
  assert.equal(store.hasLaunch(project.identity, "a"), true);
  assert.deepEqual(store.reserve(project, a), { ...first, created: false });
  assert.throws(() => store.reserve(project, { ...a, goal: "changed" }), { code: "CONFLICT" });
  assert.deepEqual(store.row(second.launch), snapshot);
  assert.equal(store.rows(project.identity).length, 2);
});
