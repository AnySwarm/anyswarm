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
