import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ControlStore, projectIdentity } from "../../../src/cli/swarm/store.js";

const cli = fileURLToPath(new URL("../../../scripts/anyswarm.js", import.meta.url));
for (const workspace of ["borrowed", "managed"] as const) {
  test(`Darwin rejects custom ${workspace} launches before reservation and preserves offline receipts`,
    { skip: process.platform !== "darwin" }, (t) => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), "darwin-control-")));
      t.after(() => rmSync(base, { recursive: true, force: true }));
      const root = join(base, "control");
      const cwd = join(base, "project");
      mkdirSync(cwd);
      const file = join(cwd, "edit");
      writeFileSync(file, "keep");
      const call = (action: string, input: object) => spawnSync(process.execPath,
        [cli, "swarm", action, "--json", JSON.stringify(input)], {
          cwd, encoding: "utf8", timeout: 5000,
          env: { PATH: process.env.PATH, ANYSWARM_CONTROL_ROOT: root },
        });
      const start = { goal: "test", requestId: "launch", backend: "script" as const, timeMs: 5000, workspace };
      for (const action of ["start", "create"]) {
        const result = call(action, start);
        assert.equal(result.status, 1);
        assert.equal(JSON.parse(result.stderr).code, "UNSUPPORTED");
        assert.equal(existsSync(root), false);
      }
      const custom = call("start", { ...start, deployment: join(cwd, "swarm-fixture.js") });
      assert.equal(JSON.parse(custom.stderr).code, "UNSUPPORTED");
      assert.equal(existsSync(root), false);
      // A stale owner PID now identifies this unrelated test process. No endpoint exists.
      const store = new ControlStore(root);
      const { launch: run } = store.reserve(projectIdentity(cwd), { ...start, action: "start" });
      assert.ok(store.claim(run, process.pid));
      const actions = [
        { action: "send", message: "edit" },
        { action: "interrupt", member: "one", expectedTurnId: "turn" },
        { action: "stop", member: "one" },
      ] as const;
      for (const command of actions)
        store.command(run, { ...command, run, requestId: command.action });
      store.close();
      const view = JSON.parse(call("inspect", { run }).stdout);
      assert.equal(view.status, "unreachable");
      assert.equal(view.readOnly, true);
      for (const command of actions) {
        const input = { ...command, run, requestId: command.action };
        assert.equal(JSON.parse(call(command.action, input).stdout).status, "pending");
        assert.equal(call(command.action, { ...input, requestId: "fresh" }).status, 1);
      }
      assert.equal(readFileSync(file, "utf8"), "keep");
    });
}

test("Darwin limits the explicit Responses route to a trusted loopback client", {
  skip: process.platform !== "darwin",
}, (t) => {
  const base=realpathSync(mkdtempSync(join(tmpdir(),"darwin-route-")));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const root=join(base,"control");
  const options={goal:"check",timeMs:1000,backend:"codex",model:"local"};
  for(const endpoint of [
    "http://127.0.0.1:8000/v1", // no key
    "http://localhost:8000/v1", "http://127.0.0.1:8000/v1?x",
    "http://127.0.0.1:8000/v1#x", "http://user@127.0.0.1:8000/v1",
    "http://127.0.0.1:70000/v1", "https://127.0.0.1:8000/v1",
  ]) {
    const result=spawnSync(process.execPath,[cli,"swarm","start","--json",JSON.stringify(options),
      "--responses-url",endpoint],{cwd:base,encoding:"utf8",
      env:{HOME:base,PATH:process.env.PATH,ANYSWARM_CONTROL_ROOT:root,
        ANYSWARM_RESPONSES_KEY:endpoint==="http://127.0.0.1:8000/v1"?"":"ephemeral"}});
    assert.equal(result.status,1);
    assert.equal(JSON.parse(result.stderr).code,"INVALID");
    assert.equal(existsSync(root),false);
  }
});
