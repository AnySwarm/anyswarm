import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { sharedResponsesRoute } from "../../../src/native-sessions/responses-route.js";
import type { StateStore } from "../../../src/native-sessions/common.js";
import { validate } from "../../../src/cli/swarm/validate.js";

test("the project boundary is Host-only, even in trusted CLI JSON", () => {
  for (const trusted of [true, false])
    for (const key of ["projectOnly", "permissions", "runtimeWorkspaceRoots"])
      assert.throws(() => validate({ action: "inspect", [key]: true }, trusted));
});

test("a project route requires confirmed scope and exactly the shell tools on every request", async t => {
  let requests = 0;
  const gateway = createServer((_req, res) => { requests++; res.end("ok"); });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => { gateway.close(); gateway.closeAllConnections(); });
  const address = gateway.address();
  assert.ok(address && typeof address === "object");
  const target = "http://127.0.0.1:" + address.port + "/v1";
  let allowed = false;
  const route = await sharedResponsesRoute({
    backend: "codex", binary: "/runtime/codex", workspace: "writable",
    model: "model", effort: "medium", baseUrl: "http://localhost", apiKey: "unused",
  }, { directory: "/state", cwd: "/project" } as StateStore,
  { account: "/account", admitted: () => allowed ? { model: "model", target } : undefined });
  t.after(() => route.close());
  const call = async (names: string[], token = route.apiKey) => (await fetch(route.baseUrl + "/responses", {
    method: "POST", headers: { "x-anyswarm-route": token },
    body: JSON.stringify({ model: "model", tools: names.map(name => ({ name, type: "function" })) }),
  })).ok;
  const shell = ["exec_command", "write_stdin"];
  assert.equal(await call(shell), false);
  allowed = true;
  assert.equal(await call(shell, "unrelated"), false);
  assert.equal(await call(shell), true);
  for (const tools of [[], ["exec_command"], [...shell, "view_image"], ["view_image", "write_stdin"]])
    assert.equal(await call(tools), false);
  assert.equal(requests, 1);
});
