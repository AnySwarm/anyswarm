import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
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
  // Empty teams still select a local profile. Give them no ambient login or
  // installed Codex: the executable must never run without an activation.
  const home = join(root, "home"),
    account = join(root, "empty-account"),
    bin = join(root, "bin"),
    nativeStarted = join(root, "native-client-started");
  for (const directory of [home, account, bin])
    mkdirSync(directory, { mode: 0o700 });
  writeFileSync(
    join(bin, "codex"),
    `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(nativeStarted)},'unexpected native client');
process.stderr.write('Empty-team fixture must not invoke Codex.\\n');
process.exit(97);
`,
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    HOME: home,
    CODEX_HOME: account,
    PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
    ANYSWARM_CONTROL_ROOT: state,
  };
  const assertNoNativeClient = () => {
    assert.equal(
      existsSync(nativeStarted),
      false,
      "empty teams must not start a native client",
    );
    assert.deepEqual(
      readdirSync(account),
      [],
      "fixture account must remain empty",
    );
  };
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
  const wait = async (predicate: (v: any) => boolean, timeoutMs = 8000) => {
    let last;
    const end = Date.now() + timeoutMs;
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
    try {
      if (launch) {
        await call("close", { run: launch }).catch(() => {});
        await pause(1200);
      }
      assertNoNativeClient();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  return {
    root,
    assertNoNativeClient,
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
