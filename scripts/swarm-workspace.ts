import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
const execute = promisify(execFile),
  image = process.env.ENVIRONMENT_PROBE_IMAGE;
assert.ok(image, "Set the reviewed same-host relay image");
const root = resolve(
  process.env.ANYSWARM_WORKSPACE_EVIDENCE ??
    "experiments/swarm-workspace-" + Date.now(),
);
mkdirSync(root, { recursive: true, mode: 0o700 });
const cwd = join(root, "source");
mkdirSync(cwd);
execFileSync("git", ["init", "--quiet", cwd]);
writeFileSync(join(cwd, "source.txt"), "tracked baseline");
execFileSync("git", ["-C", cwd, "add", "source.txt"]);
execFileSync("git", [
  "-C",
  cwd,
  "-c",
  "user.name=Fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "commit",
  "-qm",
  "fixture",
]);
writeFileSync(join(cwd, "source.txt"), "dirty owner input");
writeFileSync(join(cwd, "user.txt"), "initial owner value");
const deployment = join(root, "docker.mjs"),
  sessions = new URL("../src/sessions/index.js", import.meta.url).href;
const worker = `const f=require('fs'),r=require('readline').createInterface({input:process.stdin});r.once('line',async line=>{r.close();process.stdin.destroy();const x=JSON.parse(line);const home=process.env.HOME+'/private-marker';const resumed=f.existsSync(home);f.writeFileSync(home,x.self.id);console.log(JSON.stringify({type:'session',backend:'script',sessionId:x.self.id,resumed}));f.writeFileSync('joined-'+x.self.id,x.self.id);const end=Date.now()+10000;while(f.readdirSync('.').filter(p=>p.startsWith('joined-')).length<2){if(Date.now()>end)throw Error('peer barrier');await new Promise(r=>setTimeout(r,20));}const peers=f.readdirSync('.').filter(p=>p.startsWith('joined-')&&p!=='joined-'+x.self.id);if(!peers.some(p=>f.readFileSync(p,'utf8')!==x.self.id))throw Error('no shared peer');f.writeFileSync('proof-'+x.self.id,JSON.stringify({user:f.readFileSync('user.txt','utf8'),resumed,own:f.readFileSync(home,'utf8')===x.self.id}));console.log(JSON.stringify({type:'final',text:'shared peer read checked'}));});`;
writeFileSync(
  deployment,
  `import {dockerEnvironment,sessionProfile} from ${JSON.stringify(sessions)};export function profile({project,observe}){return sessionProfile({environment:dockerEnvironment({root:${JSON.stringify(join(root, "docker-leases"))},managedRoot:${JSON.stringify(join(root, "control"))}+'/'+arguments[0].row.launch+'/projects',image:${JSON.stringify(image)}}),workspaces:{project},observe,command:{command:'/usr/bin/node',args:['-e',${JSON.stringify(worker)}],env:{ANYSWARM_MEMBER:'1'}},settings:{backend:'script',model:'none',effort:'none',workspace:'writable',baseUrl:'http://localhost',apiKey:'none'}});}`,
);
const cli = fileURLToPath(new URL("./anyswarm.js", import.meta.url)),
  env = { ...process.env, ANYSWARM_CONTROL_ROOT: join(root, "control") };
let launch = "";
const call = async (action: string, value: object = {}) =>
  JSON.parse(
    (
      await execute(
        process.execPath,
        [cli, "swarm", action, "--cwd", cwd, "--json", JSON.stringify(value)],
        { env, timeout: 10000 },
      )
    ).stdout,
  );
const wait = async (predicate: (view: any) => boolean) => {
  let last;
  const end = Date.now() + 90000;
  while (Date.now() < end) {
    last = await call("inspect", { run: launch });
    if (predicate(last)) return last;
    await pause(100);
  }
  throw Error(JSON.stringify(last));
};
try {
  const receipt = await call("start", {
    requestId: "docker-control",
    goal: "same shared goal",
    workspace: "managed",
    backend: "script",
    deployment,
    timeMs: 120000,
    turnMs: 30000,
    count: 2,
    maxAgents: 4,
    maxConcurrent: 2,
  });
  launch = receipt.launch;
  let view = await wait((v) => v.counts?.waiting === 2);
  const first = view.members[0];
  await call("send", {
    member: first.id,
    message: "read again",
    requestId: "same-thread",
  });
  await pause(200);
  view = await wait(
    (v) =>
      v.counts?.waiting === 2 &&
      JSON.parse(
        readFileSync(join(v.resultDirectory, "proof-" + first.id), "utf8"),
      ).resumed,
  );
  for (const member of view.members) await call("stop", { member: member.id });
  await wait((v) => v.counts?.stopped === 2);
  writeFileSync(
    join(view.resultDirectory, "user.txt"),
    "edited at zero members",
  );
  await call("spawn", { count: 1 });
  view = await wait((v) => v.members.length === 3 && v.counts?.waiting === 1);
  const fresh = view.members.at(-1),
    proof = JSON.parse(
      readFileSync(join(view.resultDirectory, "proof-" + fresh.id), "utf8"),
    );
  assert.equal(proof.user, "edited at zero members");
  assert.equal(proof.own, true);
  assert.equal(proof.resumed, false);
  assert.equal(
    readFileSync(join(cwd, "source.txt"), "utf8"),
    "dirty owner input",
  );
  const project = view.resultDirectory;
  await call("close", { requestId: "close-docker" });
  view = await wait((v) => v.status === "closed");
  assert.equal(view.report.resources, "released");
  assert.ok(readdirSync(project).includes("source.txt"));
  const containers = execFileSync(
    "docker",
    ["ps", "-aq", "--filter", "label=anyswarm.project=" + view.projectId],
    { encoding: "utf8" },
  ).trim();
  assert.equal(containers, "");
  const summary = {
    mode: "real managed Docker",
    image,
    resources: view.report.resources,
    retained: true,
    zeroThenRejoin: true,
    sameMemberPrivateState: true,
    peerRead: true,
    sourcePreserved: true,
    modelRequests: 0,
  };
  writeFileSync(join(root, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
} finally {
  if (launch) await call("close", { run: launch }).catch(() => {});
}
