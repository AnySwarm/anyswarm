import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
const execute = promisify(execFile);
const duration = Number(process.env.ANYSWARM_SOAK_MS ?? 7200000);
assert.ok(duration >= 10000 && duration <= 7200000);
const root = resolve(
  process.env.ANYSWARM_SOAK_EVIDENCE ?? "experiments/swarm-long-" + Date.now(),
);
mkdirSync(root, { recursive: true, mode: 0o700 });
const project = join(root, "workload");
mkdirSync(project, { mode: 0o700 });
execFileSync("git", ["init", "--quiet", project]);
const state = join(root, "control");
const cli = fileURLToPath(new URL("./anyswarm.js", import.meta.url));
const deployment = join(root, "deployment.mjs");
const sessions = fileURLToPath(
  new URL("../src/sessions/index.js", import.meta.url),
);
writeFileSync(
  deployment,
  `
import {sessionProfile} from ${JSON.stringify(new URL("file://" + sessions).href)};
export function profile({environment,project,observe}){
 return sessionProfile({environment,workspaces:{project},observe,
 command:{command:process.execPath,args:['-e',${JSON.stringify(`
const fs=require('fs'),r=require('readline').createInterface({input:process.stdin});
r.once('line',line=>{r.close();process.stdin.destroy();const x=JSON.parse(line);const home=process.env.HOME;
let round=0;try{round=Number(fs.readFileSync(home+'/round','utf8'))}catch{};round++;fs.writeFileSync(home+'/round',String(round));
console.log(JSON.stringify({type:'session',backend:'script',sessionId:x.self.id,resumed:round>1}));
fs.appendFileSync('proof',round+'\\n');if(round<=2)fs.writeFileSync('SWARM-EVIDENCE.md','Remaining: recheck the retained source. Generation '+round);
console.log(JSON.stringify({type:'final',text:'generation '+round}));});
`)}],env:{ANYSWARM_MEMBER:'1'}},settings:{backend:'script',model:'none',effort:'none',workspace:'writable',baseUrl:'http://localhost',apiKey:'none'}});
}
`,
  { mode: 0o600 },
);
const env = { ...process.env, ANYSWARM_CONTROL_ROOT: state };
const call = async (action: string, args: object = {}) => {
  const started = performance.now();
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
          JSON.stringify(args),
        ],
        { env, timeout: 5000 },
      )
    ).stdout,
  );
  return { value: result, ms: performance.now() - started };
};
const start = Date.now();
const launch = await call("start", {
  goal: "Continue the local regression and record checkable evidence. Preserve user edits.",
  timeMs: duration,
  count: 1,
  maxAgents: 2,
  maxConcurrent: 1,
  continue: true,
  backend: "script",
  deployment,
  requestId: "soak-start",
});
writeFileSync(
  join(root, "launch.json"),
  JSON.stringify({ started: start, ...launch }),
);
let view: any;
const readyEnd = Date.now() + 10000;
while (Date.now() < readyEnd) {
  view = (await call("inspect", { run: launch.value.launch })).value;
  if (view.reason === "NO_NEW_EVIDENCE" && view.counts.waiting === 1) break;
  await pause(100);
}
assert.equal(view.reason, "NO_NEW_EVIDENCE");
assert.equal(view.members.length, 1);
assert.equal(view.members[0].status, "idle");
const early = readFileSync(join(project, "proof"), "utf8");
assert.ok(early.trim().split("\n").length >= 4);
writeFileSync(
  join(root, "early.json"),
  JSON.stringify({
    at: Date.now(),
    view,
    proof: early,
    modelRequests: 0,
    launcherExited: true,
    mcpConnected: false,
  }),
);
const target = start + Math.floor(duration / 2);
await pause(Math.max(0, target - Date.now()));
view = (await call("inspect", { run: launch.value.launch })).value;
assert.equal(view.status, "open");
assert.equal(view.reason, "NO_NEW_EVIDENCE");
assert.equal(
  readFileSync(join(project, "proof"), "utf8"),
  early,
  "idle has no repeated work",
);
const middle = await call("send", {
  run: launch.value.launch,
  message: "Verify the retained tree once more and pause without new evidence.",
  expectedRevision: 0,
  requestId: "soak-followup",
});
const followEnd = Date.now() + 10000;
while (Date.now() < followEnd) {
  view = (await call("inspect", { run: launch.value.launch })).value;
  if (
    view.revision === 1 &&
    view.reason === "NO_NEW_EVIDENCE" &&
    view.counts.waiting === 1
  )
    break;
  await pause(100);
}
assert.equal(view.revision, 1);
assert.equal(view.members[0].confirmedRevision, 1);
const after = readFileSync(join(project, "proof"), "utf8");
assert.ok(after.length > early.length);
writeFileSync(
  join(root, "middle.json"),
  JSON.stringify({ at: Date.now(), view, proof: after, controlMs: middle.ms }),
);
await pause(Math.max(0, start + duration + 1000 - Date.now()));
const closeEnd = Date.now() + 20000;
while (Date.now() < closeEnd) {
  view = (await call("inspect", { run: launch.value.launch })).value;
  if (view.status === "closed") break;
  await pause(100);
}
assert.equal(view.status, "closed");
assert.equal(view.report.outcome, "expired");
assert.equal(view.report.resources, "released");
assert.equal(readFileSync(join(project, "proof"), "utf8"), after);
const final = {
  elapsedMs: Date.now() - start,
  configuredMs: duration,
  phase: "completed",
  modelRequests: 0,
  report: view.report,
  launchMs: launch.ms,
  lateControlMs: middle.ms,
  preserved: true,
};
writeFileSync(join(root, "final.json"), JSON.stringify(final));
console.log(JSON.stringify(final));
