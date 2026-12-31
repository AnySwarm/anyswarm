import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { sharedResponsesRoute } from "../../../src/native-sessions/responses-route.js";
import type { StateStore } from "../../../src/native-sessions/common.js";
import { projectConfigGuard } from "../../../src/native-sessions/project-permissions.js";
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
  const call = async (names: string[], token: string = route.apiKey) => (await fetch(route.baseUrl + "/responses", {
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

test("only the exact Host project may be marked untrusted by session flags", () => {
  const cwd = "/tmp/seed", project = { [cwd]: { trust_level: "untrusted" } };
  const snapshot = () => ({
    config: { projects: project, model: "example" },
    layers: [
      { name: { type: "sessionFlags" }, config: { projects: project } },
      { name: { type: "user" }, config: { model: "example" } },
    ],
  });
  const guard = projectConfigGuard(cwd);
  guard(snapshot());
  guard(snapshot());
  for (const projects of [
    undefined, {}, { "/tmp/other": project[cwd] }, { ...project, "/tmp/other": project[cwd] },
    { [cwd]: { trust_level: "trusted" } }, { [cwd]: { ...project[cwd], extra: true } },
  ]) {
    const { config, layers } = snapshot();
    assert.throws(() => projectConfigGuard(cwd)({ config: { projects }, layers }), /UNSUPPORTED/);
    assert.throws(() => projectConfigGuard(cwd)({ config, layers: [
      { ...layers[0], config: { projects } }, layers[1],
    ] }), /UNSUPPORTED/);
  }
  const { config, layers } = snapshot();
  for (const type of ["user", "system", "project", "sessionFlags"])
    assert.throws(() => projectConfigGuard(cwd)({ config, layers: [
      ...layers, { name: { type }, config: { projects: project } },
    ] }), /UNSUPPORTED/);
  assert.throws(() => guard({ config: { ...config, model: "changed" }, layers }), /UNSUPPORTED/);
  assert.throws(() => guard({ config, layers: [layers[0], { ...layers[1], version: "changed" }] }), /UNSUPPORTED/);
});
