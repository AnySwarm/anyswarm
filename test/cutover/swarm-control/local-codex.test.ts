import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startSwarm } from "../../../src/core/index.js";
import {
  localWorktree,
  prepareWorkspace,
  localCodexProfile,
} from "../../../src/sessions/index.js";

test(
  "local sign-in references the account and confirms the sandbox before dispatch",
  { timeout: 15000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), "local-auth-"));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const account = join(base, "account"),
      projectDir = join(base, "project"),
      binary = join(base, "codex"),
      log = join(base, "rpc.jsonl");
    mkdirSync(account);
    mkdirSync(projectDir);
    writeFileSync(join(account, "sentinel"), "account-not-copied");
    writeFileSync(
      binary,
      `#!${process.execPath}
const fs=require('fs');let thread;
const send=v=>console.log(JSON.stringify(v));
require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!m.id)return;
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method,params:m.params,account:process.env.CODEX_HOME,tmp:process.env.TMPDIR})+'\\n');
if(m.method==='initialize')send({id:m.id,result:{}});
if(m.method==='config/read')send({id:m.id,result:{config:{model:'configured-test',model_provider:'openai'}}});
if(m.method==='account/read')send({id:m.id,result:{account:{type:'chatgpt'},requiresOpenaiAuth:true}});
if(m.method.startsWith('thread/')){thread=m.params.threadId||'thread-one';send({id:m.id,result:{thread:{id:thread,ephemeral:false},sandbox:{type:'workspaceWrite',networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true,writableRoots:[m.params.cwd]}}});}
if(m.method==='turn/start'){const id='turn-'+m.id;send({id:m.id,result:{turn:{id}}});send({method:'turn/started',params:{threadId:thread,turn:{id}}});fs.appendFileSync(${JSON.stringify(join(projectDir, "proof"))},'one\\n');send({method:'item/completed',params:{threadId:thread,turnId:id,item:{type:'agentMessage',phase:'final_answer',text:'ok'}}});send({method:'turn/completed',params:{threadId:thread,turn:{id,status:'completed'}}});}
});`,
      { mode: 0o700 },
    );
    const project = await prepareWorkspace({
      kind: "borrowed",
      directory: projectDir,
    });
    const environment = localWorktree({ root: join(base, "leases") });
    const peer = (() => {
      const previous = process.env.CODEX_HOME;
      try {
        process.env.CODEX_HOME = account;
        return localCodexProfile({
          environment,
          workspaces: { project },
          binary,
          permission: "workspace-write",
          provider: "openai",
          effort: "medium",
        });
      } finally {
        if (previous === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = previous;
      }
    })();
    const run = await startSwarm(
      { profiles: { peer }, timeout: "10s", until: "initial-turns" },
      async (s) => {
        await s.spawn({
          name: "one",
          profile: "peer",
          workspace: "project",
          prompt: "write proof",
        });
      },
    );
    const report = await run.result();
    assert.equal(report.outcome, "completed");
    assert.equal(report.resources, "released");
    const rpc = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    assert.ok(rpc.every((r) => r.account === account));
    assert.deepEqual(
      rpc
        .filter((r) => r.method === "thread/start")
        .map((r) => [
          r.params.sandbox,
          r.params.approvalPolicy,
          r.params.modelProvider,
        ]),
      [["workspace-write", "never", "openai"]],
    );
    assert.ok(
      rpc.findIndex((r) => r.method === "account/read") <
        rpc.findIndex((r) => r.method === "turn/start"),
    );
    assert.equal(
      readFileSync(join(account, "sentinel"), "utf8"),
      "account-not-copied",
    );
    const fixture = readFileSync(binary, "utf8");
    for (const [name, from, to] of [
      ["network", "networkAccess:false", "networkAccess:true"],
      ["tmp", "excludeSlashTmp:true", "excludeSlashTmp:false"],
      [
        "roots",
        "writableRoots:[m.params.cwd]",
        'writableRoots:[m.params.cwd,"/tmp"]',
      ],
      ["missing-flags", "excludeTmpdirEnvVar:true,", ""],
      ["login", "account:{type:'chatgpt'}", "account:null"],
    ]) {
      const prior = readFileSync(log, "utf8").split(
        '"method":"turn/start"',
      ).length;
      writeFileSync(binary, fixture.replace(from, to), { mode: 0o700 });
      const limited = localCodexProfile({
        environment: localWorktree({ root: join(base, "leases-" + name) }),
        workspaces: { project },
        binary,
        accountDirectory: account,
        provider: "openai",
      });
      const failed = await startSwarm(
        { profiles: { limited }, timeout: "2s", until: "initial-turns" },
        async (s) => {
          await s.spawn({
            name,
            profile: "limited",
            workspace: "project",
            prompt: "must not reach turn/start",
          });
        },
      );
      assert.equal((await failed.result()).resources, "released");
      assert.equal(
        readFileSync(log, "utf8").split('"method":"turn/start"').length,
        prior,
        name + " failed closed before model dispatch",
      );
    }
    assert.throws(
      () =>
        localCodexProfile({
          environment: { ...environment, trustedLocal: undefined },
          accountDirectory: account,
          binary,
        }),
      { code: "UNSUPPORTED" },
    );
    assert.throws(
      () =>
        localCodexProfile({
          environment,
          accountDirectory: join(base, "missing"),
          binary,
        }),
      { code: "MISSING_LOGIN" },
    );
  },
);
