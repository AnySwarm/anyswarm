import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
const execute = promisify(execFile);
const root = resolve(
  process.env.ANYSWARM_LATENCY_EVIDENCE ??
    mkdtempSync(join(tmpdir(), "swarm-latency-")),
);
mkdirSync(root, { recursive: true, mode: 0o700 });
const project = join(root, "project");
mkdirSync(project);
execFileSync("git", ["init", "--quiet", project]);
const env = { ...process.env, ANYSWARM_CONTROL_ROOT: join(root, "control") };
const cli = fileURLToPath(new URL("./anyswarm.js", import.meta.url));
const fixture = join(root, "deployment.mjs");
writeFileSync(
  fixture,
  `export {profile} from ${JSON.stringify(new URL("../test/cutover/swarm-control/script.js", import.meta.url).href)};`,
);
const call = async (action: string, value: object) => {
  const start = performance.now();
  const result = JSON.parse(
    (
      await execute(
        process.execPath,
        [
          cli,
          "swarm",
          action,
          "--cwd",
          project,
          "--json",
          JSON.stringify(value),
        ],
        { env, timeout: 5000 },
      )
    ).stdout,
  );
  return { ms: performance.now() - start, result };
};
const trials: {
  trial: number;
  launchMs: number;
  statusMs: number;
  launch: string;
}[] = [];
for (let trial = 0; trial < 30; trial++) {
  const launch = await call("start", {
    requestId: "trial-" + trial,
    goal: "latency probe",
    timeMs: 10000,
    count: 1,
    maxAgents: 1,
    maxConcurrent: 1,
    backend: "script",
    deployment: fixture,
  });
  let status;
  for (let i = 0; i < 100; i++) {
    status = await call("inspect", { run: launch.result.launch });
    if (status.result.counts?.waiting === 1) break;
    await pause(20);
  }
  assert.equal(status?.result.counts.waiting, 1);
  const live = await call("inspect", { run: launch.result.launch });
  await call("close", { run: launch.result.launch });
  let final;
  for (let i = 0; i < 100; i++) {
    final = (await call("inspect", { run: launch.result.launch })).result;
    if (final.status === "closed") break;
    await pause(20);
  }
  assert.equal(final.report.resources, "released");
  trials.push({
    trial,
    launchMs: launch.ms,
    statusMs: live.ms,
    launch: launch.result.launch,
  });
  writeFileSync(join(root, "trials.json"), JSON.stringify(trials));
}
const distribution = (key: "launchMs" | "statusMs") => {
  const values = trials.map((t) => t[key]).sort((a, b) => a - b);
  return {
    min: values[0],
    median: values[14],
    p95: values[28],
    max: values[29],
  };
};
const summary = {
  trials: 30,
  modelRequests: 0,
  launchMs: distribution("launchMs"),
  statusMs: distribution("statusMs"),
  platform: process.platform,
  node: process.version,
};
writeFileSync(join(root, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
assert.ok(summary.launchMs.p95 <= 2000);
assert.ok(summary.statusMs.p95 <= 1000);
