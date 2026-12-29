import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { setup } from "./fixture.js";
import { ControlStore, projectIdentity } from "../../../src/cli/swarm/store.js";
import { InteractiveRun } from "../../../src/cli/swarm/program.js";
import { validate } from "../../../src/cli/swarm/validate.js";
import {
  localWorktree,
  prepareWorkspace,
} from "../../../src/sessions/index.js";
import { profile } from "./script.js";

test(
  "a disconnected owner records the final observed tree without an inspection client",
  { timeout: 6000 },
  async (t) => {
    const h = setup(t),
      store = new ControlStore(h.state);
    try {
      const command = validate({
        action: "start",
        requestId: "unobserved",
        goal: "one round",
        timeMs: 1000,
        count: 1,
        maxAgents: 1,
        maxConcurrent: 1,
      });
      const receipt = store.reserve(projectIdentity(h.cwd), command);
      store.claim(receipt.launch, process.pid);
      const run = new InteractiveRun(store.row(receipt.launch), store, command),
        environment = localWorktree({ root: join(h.root, "leases") }),
        project = await prepareWorkspace({
          kind: "borrowed",
          directory: h.cwd,
        });
      const peer = await profile({
        environment,
        project,
        command,
        observe: (event) => run.observe(event as never),
      });
      await run.start(peer, h.cwd);
      assert.equal(run.view.status, "closed");
      assert.equal((run.view.report as any).resources, "released");
      assert.equal(run.view.tree?.baseline.files.length, 0);
      assert.ok(
        run.view.tree?.current.files.some(
          (file) => file.path === "proof" && file.sha256,
        ),
      );
      assert.equal(
        run.view.handoff?.checks.find(
          (check) => check.name === "git diff --check",
        )?.exitCode,
        0,
      );
    } finally {
      store.close();
    }
  },
);
