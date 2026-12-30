import assert from "node:assert/strict";
import { test } from "node:test";
import { createHost } from "../../../src/core/index.js";
import { watchRuntime } from "../../../src/cli/swarm/observations.js";

test("runtime observations recover a real recorder GAP by taking a fresh snapshot", async () => {
  const run = await createHost({ window: 1, profiles: {} }).start(
    { name: "gap-run", setup: async () => {} },
    null,
    {
      deadlineMs: 1000,
      maxMembers: 1,
      maxConcurrent: 1,
      maxActivations: 1,
      maxQueue: 1,
      maxSubscriptions: 1,
      maxRedeliveries: 1,
      turnMs: 500,
    },
    { requestId: "gap" },
  );
  const original = await run.snapshot();
  await run.result();
  const kinds: string[] = [];
  await watchRuntime(
    run,
    (kind) => kinds.push(kind),
    new AbortController().signal,
    original.cursor,
  );
  assert.ok(kinds.includes("observation.gap"));
  assert.equal((await run.snapshot()).coverage, "complete");
});
