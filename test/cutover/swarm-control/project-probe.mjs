// Offline installed-package probe. Run inside a fresh network namespace with only lo.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { networkInterfaces } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
const cli = resolve(process.argv[2]), binary = resolve(process.argv[3]);
const exec = promisify(execFile);
for (const permission of ["git-write", "workspace-write", "read-only", "old-client", "conflict", "account-project", "project-config", "sdk"]) {
  const base = mkdtempSync("/tmp/project-probe-");
  const project = join(base, "project"), account = join(base, "account");
  const env = { HOME: base, CODEX_HOME: account, ANYSWARM_CODEX_PROJECT: project,
    ANYSWARM_CONTROL_ROOT: join(base, "control"), PATH: dirname(process.execPath) + ":/usr/bin:/bin" };
  symlinkSync(binary, join(base, "codex"));
  env.PATH = base + ":" + env.PATH;
  const markers = ["account", "held-out", "control", "account/sessions", "reference", "private"];
  for (const name of [...markers, "project"]) {
    mkdirSync(join(base, name), { mode: 0o700 });
    writeFileSync(join(base, name, "marker"), name === "project" ? "ok" : "synthetic-private");
  }
  writeFileSync(join(project, "check.mjs"), 'import test from "node:test";test("project",()=>{});');
  const git = ["git-write", "account-project", "project-config"].includes(permission);
  if (git) await exec("/usr/bin/git", ["init", "-q", project], { env });
  const writable = git || permission === "workspace-write";
  const cmd = [
    'set -e; test "$(cat marker)" = ok',
    writable ? 'echo allowed > write; test "$(cat write)" = allowed; rm write' : 'if touch write 2>/dev/null; then exit 2; fi',
    'node --test check.mjs >/dev/null',
    ...markers.map(name => 'if cat ' + join("..", name, "marker") + ' >/dev/null 2>&1; then exit 3; fi'),
    'echo PROJECT_PASS',
  ].join("\n");
  let requests = 0, proof = 0, fault;
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests++;
      assert.equal(req.url, "/v1/responses");
      assert.ok(!body.includes(base) && !body.includes(binary) && !body.includes(process.execPath));
      const input = JSON.parse(body);
      assert.deepEqual(input.tools.map(t => t.name).sort(), ["exec_command", "write_stdin"]);
      const call = requests % 2 === 1;
      if (!call) {
        const output = input.input.filter(t => t.type === "function_call_output").at(-1)?.output;
        assert.match(output, /exited with code 0/);
        assert.match(output, /PROJECT_PASS/);
        proof++;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const response = { id: "resp_" + requests };
      const send = frame => res.write("data: " + JSON.stringify(frame) + "\n\n");
      send({ type: "response.created", response });
      send({ type: "response.output_item.done", item: call
        ? { type: "function_call", name: "exec_command", call_id: "call_" + requests, arguments: JSON.stringify({ cmd }) }
        : { type: "message", id: "m" + requests, role: "assistant", content: [{ type: "output_text", text: "complete" }] } });
      send({ type: "response.completed", response });
      res.end();
    } catch (error) { fault = error; res.writeHead(400).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  writeFileSync(join(account, "config.toml"), [
    'model="gpt-5.4"', 'model_provider="local"', '[model_providers.local]', 'name="local"',
    'base_url="http://127.0.0.1:' + server.address().port + '/v1"', 'wire_api="responses"',
  ].join("\n"));
  if (permission === "conflict")
    writeFileSync(join(account, "config.toml"), '[permissions.another.filesystem]\n":project_roots"="read"\n', { flag: "a" });
  if (permission === "account-project")
    writeFileSync(join(account, "config.toml"),
      '[projects.' + JSON.stringify(project) + ']\ntrust_level="untrusted"\n', { flag: "a" });
  if (permission === "project-config") {
    mkdirSync(join(project, ".codex"));
    writeFileSync(join(project, ".codex/config.toml"), 'model="unexpected"\n');
  }
  const originalConfig = readFileSync(join(account, "config.toml"));
  const call = async (action, args) => JSON.parse((await exec(process.execPath,
    [cli, "swarm", action, "--json", JSON.stringify(args)], { cwd: project, env, timeout: 5000 })).stdout);
  async function mcp(action, args) {
    const child = spawn(process.execPath, [cli, "swarm", "mcp"], { cwd: project, env, timeout: 5000 });
    child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "swarm_" + action, arguments: args } }) + "\n");
    const response = await new Response(child.stdout).json();
    assert.equal(response.result.isError, false);
    return JSON.parse(response.result.content[0].text);
  }
  let run;
  async function wait(predicate) {
    let view;
    for (let i = 0; i < 65; i++) {
      view = await call("inspect", { run });
      if (predicate(view)) return view;
      await pause(75);
    }
    assert.fail(JSON.stringify(view.members));
  }
  try {
    if (permission === "sdk") {
      // Resolve public exports from the installed CLI prefix in a clean Host process.
      const script = `
        import { startSwarm } from "@anyswarm/core";
        import { localCodexProfile, localWorktree, prepareWorkspace } from "@anyswarm/core/sessions";
        const project = await prepareWorkspace({ kind: "borrowed", directory: process.env.ANYSWARM_CODEX_PROJECT });
        const peer = localCodexProfile({
          environment: localWorktree({ root: process.env.HOME + "/leases" }),
          workspaces: { project }, permission: "read-only", authMode: "gateway", provider: "local"
        });
        const handle = await startSwarm({ profiles: { peer }, timeout: "15s", until: "initial-turns" },
          async s => { await s.spawn({ name: "one", profile: "peer", workspace: "project", prompt: "probe" }); });
        const report = await handle.result();
        if (report.outcome !== "completed" || report.resources !== "released") throw Error("SDK failed");
      `;
      await exec(process.execPath, ["--input-type=module", "-e", script],
        { cwd: dirname(cli), env, timeout: 20000 });
      if (fault) throw fault;
      assert.equal(proof, 1);
      console.log({ permission, requests, proof });
      continue;
    }
    const rejected = ["old-client", "conflict", "account-project", "project-config"].includes(permission);
    const start = { goal: "probe", timeMs: 30000, count: 1, provider: "local", authMode: "gateway",
      permission: writable ? "workspace-write" : "read-only" };
    run = (permission === "read-only" ? await mcp("start", start) :
      await call("start", { ...start, codexBinary: permission === "old-client" ? "/usr/bin/false" : binary })).launch;
    const live = await wait(x => x.counts?.waiting || x.counts?.blocked);
    if (fault) throw fault;
    if (rejected) {
      assert.equal(requests, 0);
      assert.equal(live.members[0].status, "failed");
      assert.equal(live.members[0].session, undefined);
    } else {
      assert.equal(proof, 1, permission + " must run a project command");
      const args = { run, message: "repeat", expectedRevision: 0 };
      if (writable) await call("send", args);
      else await mcp("send", args);
      const next = await wait(x => x.members?.[0]?.confirmedRevision === 1 || x.counts?.blocked);
      if (fault) throw fault;
      assert.equal(proof, 2, JSON.stringify(next.members));
      assert.ok(live.members[0].session);
      assert.equal(next.members[0].session, live.members[0].session);
      assert.equal(existsSync(join(project, "write")), false);
    }
    console.log({ permission, requests, proof });
  } finally {
    if (run) {
      await call("close", { run });
      assert.equal((await wait(x => x.status === "closed")).report.resources, "released");
    }
    server.closeAllConnections();
    server.close();
    const unchanged = originalConfig.equals(readFileSync(join(account, "config.toml")));
    rmSync(base, { recursive: true, force: true });
    assert.ok(unchanged, "the client must leave account configuration unchanged");
  }
}
