import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import type { TestContext } from "node:test";
import { RpcProcess, object } from "../../../src/native-sessions/common.js";
const execute = promisify(execFile);
export const cli = fileURLToPath(
  new URL("../../../scripts/anyswarm.js", import.meta.url),
);
export const fixture = fileURLToPath(new URL("./script.js", import.meta.url));
export function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "swarm-control-")),
    cwd = join(root, "project"),
    state = join(root, "control");
  mkdirSync(cwd);
  execFileSync("git", ["init", "--quiet", cwd]);
  const env = { ...process.env, ANYSWARM_CONTROL_ROOT: state };
  let launch = "";
  const call = async (action: string, value: object = {}, directory = cwd) =>
    JSON.parse(
      (
        await execute(
          process.execPath,
          [
            cli,
            "swarm",
            action,
            "--json",
            JSON.stringify(value),
            "--cwd",
            directory,
          ],
          { env, timeout: 5000 },
        )
      ).stdout,
    );
  const wait = async (predicate: (v: any) => boolean) => {
    let last;
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      last = await call("inspect", { run: launch });
      if (Array.isArray(last?.members) && predicate(last)) return last;
      await pause(30);
    }
    assert.fail(JSON.stringify(last));
  };
  const start = async (args: object = {}) => {
    const receipt = await call("start", {
      requestId: "launch",
      goal: "fix",
      timeMs: 30000,
      count: 1,
      maxAgents: 6,
      maxConcurrent: 4,
      backend: "script",
      deployment: fixture,
      ...args,
    });
    launch = receipt.launch;
    return receipt;
  };
  const mcp = (directory = cwd) => {
    const rpc = new RpcProcess(
      process.execPath,
      [cli, "swarm", "mcp"],
      env,
      directory,
    );
    t.after(() => rpc.close());
    return {
      rpc,
      async tool(action: string, args: object = {}) {
        const result = object(
          await rpc.request("tools/call", {
            name: "swarm_" + action,
            arguments: args,
          }),
        );
        return JSON.parse((result.content as any[])[0].text);
      },
    };
  };
  t.after(async () => {
    if (launch) {
      await call("close", { run: launch }).catch(() => {});
      await pause(1200);
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    cwd,
    state,
    env,
    call,
    wait,
    start,
    mcp,
    setLaunch: (value: string) => {
      launch = value;
    },
  };
}
