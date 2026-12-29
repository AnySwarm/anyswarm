import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RpcProcess, object } from "../src/native-sessions/common.js";
const run = promisify(execFile);
const archive = resolve(process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE ?? "");
assert.ok(
  process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE &&
    process.env.ANYSWARM_TEST_PACKAGE_SHA256,
  "Set the immutable candidate archive and SHA-256",
);
const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
assert.equal(sha256, process.env.ANYSWARM_TEST_PACKAGE_SHA256);
const root = process.env.ANYSWARM_INSTALLED_EVIDENCE
  ? resolve(process.env.ANYSWARM_INSTALLED_EVIDENCE)
  : mkdtempSync(join(tmpdir(), "swarm-installed-"));
mkdirSync(root, { recursive: true, mode: 0o700 });
const consumer = join(root, "consumer"),
  home = join(root, "codex-home");
mkdirSync(consumer);
mkdirSync(home, { mode: 0o700 });
await run("npm", [
  "install",
  "--offline",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--prefix",
  consumer,
  archive,
]);
const installed = join(consumer, "node_modules", "@anyswarm", "core"),
  cli = join(installed, "dist/scripts/anyswarm.js");
const manifest = JSON.parse(
  readFileSync(join(installed, "package.json"), "utf8"),
);
assert.equal(manifest.dependencies, undefined);
assert.equal(manifest.devDependencies, undefined);
const env = {
  PATH: join(consumer, "node_modules/.bin") + ":" + process.env.PATH,
  HOME: home,
  CODEX_HOME: home,
  ANYSWARM_CONTROL_ROOT: join(root, "state"),
};
const codex = process.env.ANYSWARM_CODEX_BINARY ?? "codex";
const command = async (args: string[]) =>
  JSON.parse(
    (await run(codex, args, { env, cwd: consumer, timeout: 15000 })).stdout,
  );
const added = await command([
  "plugin",
  "marketplace",
  "add",
  installed,
  "--json",
]);
assert.equal(added.marketplaceName, "anyswarm-local");
await command(["plugin", "add", "anyswarm@anyswarm-local", "--json"]);
async function discover() {
  const rpc = new RpcProcess(codex, ["app-server"], env, consumer);
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "anyswarm-installed-test", version: "1" },
      capabilities: { experimentalApi: true },
    });
    rpc.send({ method: "initialized", params: {} });
    const skills = object(
      await rpc.request("skills/list", { cwds: [consumer], forceReload: true }),
    );
    assert.ok(
      (skills.data as any[]).some((d) =>
        d.skills.some((s: any) => s.name === "anyswarm:swarm" && s.enabled),
      ),
      "actual Codex skill discovery",
    );
    await rpc.request("thread/start", {
      cwd: consumer,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
    });
    const status = object(await rpc.request("mcpServerStatus/list", {}));
    const server = (status.data as any[]).find((s) => s.name === "anyswarm");
    assert.equal(server.serverInfo.name, "anyswarm-control");
    assert.equal(Object.keys(server.tools).length, 9);
    return {
      skill: "anyswarm:swarm",
      tools: Object.keys(server.tools).sort(),
      serverVersion: server.serverInfo.version,
    };
  } finally {
    await rpc.close();
  }
}
const discovered = await discover();
await command(["plugin", "remove", "anyswarm@anyswarm-local", "--json"]);
await command(["plugin", "add", "anyswarm@anyswarm-local", "--json"]);
await discover();
const help = JSON.parse(
  (
    await run(process.execPath, [cli, "swarm", "--help"], {
      env,
      cwd: consumer,
    })
  ).stdout,
);
assert.match(help.usage, /anyswarm swarm/);
const sdk = await run(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    "import {startSwarm} from '@anyswarm/core/run'; import {openRecord} from '@anyswarm/core/analysis'; const run=await startSwarm({profiles:{},timeout:'2s'},async()=>{}); const report=await run.result(); if(report.resources!=='released'||openRecord(await run.exportRecord()).verify().verdict!=='consistent')throw Error('SDK check failed');",
  ],
  { env, cwd: consumer, timeout: 5000 },
);
const summary = {
  archiveSha256: sha256,
  packageVersion: manifest.version,
  pluginVersion: "0.2.0",
  codexVersion: (
    await run(codex, ["--version"], { env, cwd: consumer })
  ).stdout.trim(),
  ...discovered,
  removeReinstall: true,
  sdk: true,
  modelRequests: 0,
  platform: process.platform,
  interactiveUi: "unverified",
};
writeFileSync(join(root, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
