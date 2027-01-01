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
import { validate } from "../../../src/cli/swarm/validate.js";

test("CLI input cannot supply project permission overrides", () => {
  for (const trusted of [true, false])
    for (const key of ["projectOnly", "permissions", "runtimeWorkspaceRoots"])
      assert.throws(() => validate({ action: "inspect", [key]: true }, trusted));
});

test("gateway validation accepts only an explicit configured provider name", () => {
  assert.throws(
    () => validate({ action: "start", goal: "x", timeMs: 1000, authMode: "gateway" }),
    /INVALID/,
  );
  for (const authMode of [null, false, ""])
    assert.throws(
      () => validate({ action: "start", goal: "x", timeMs: 1000, authMode } as never),
      /INVALID/,
    );
  assert.throws(
    () => validate({ action: "start", goal: "x", timeMs: 1000, authMode: "gateway", provider: "https://127.0.0.1" }),
    /INVALID/,
  );
  assert.equal(
    validate({ action: "start", goal: "x", timeMs: 1000, authMode: "gateway", provider: "gpt_proxy" }).authMode,
    "gateway",
  );
});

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
if(m.method.startsWith('thread/')){thread=m.params.threadId||'thread-one';send({id:m.id,result:{modelProvider:'gpt_proxy',thread:{id:thread,modelProvider:'gpt_proxy',ephemeral:false},sandbox:{type:'workspaceWrite',networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true,writableRoots:[m.params.cwd]}}});}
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
    assert.equal(report.outcome, "completed", JSON.stringify(report));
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

test(
  "gateway uses gpt_proxy despite a legacy project selector and never falls back to ChatGPT login",
  { timeout: 15000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), "local-gateway-"));
    const previous = process.env.ANYSWARM_CODEX_PROJECT;
    t.after(() => {
      if (previous === undefined) delete process.env.ANYSWARM_CODEX_PROJECT;
      else process.env.ANYSWARM_CODEX_PROJECT = previous;
    });
    process.env.ANYSWARM_CODEX_PROJECT = join(base, "project");
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const account = join(base, "account"),
      projectDir = join(base, "project"),
      binary = join(base, "codex"),
      log = join(base, "rpc.jsonl");
    mkdirSync(account);
    mkdirSync(projectDir);
    writeFileSync(
      binary,
      `#!${process.execPath}
const fs=require('fs');let thread;
const send=v=>console.log(JSON.stringify(v));
require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!m.id)return;
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method,params:m.params})+'\\n');
if(m.method==='initialize')send({id:m.id,result:{}});
if(m.method==='config/read')send({id:m.id,result:{config:{model:'gateway-test',model_provider:'gpt_proxy'}}});
if(m.method==='account/read')send({id:m.id,result:{account:null}});
if(m.method.startsWith('thread/')){thread=m.params.threadId||'thread-gateway';send({id:m.id,result:{modelProvider:'gpt_proxy',thread:{id:thread,modelProvider:'gpt_proxy',ephemeral:false},sandbox:{type:'workspaceWrite',networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true,writableRoots:[m.params.cwd]}}});}
if(m.method==='turn/start'){const id='turn-'+m.id;send({id:m.id,result:{turn:{id}}});send({method:'turn/started',params:{threadId:thread,turn:{id}}});send({method:'item/completed',params:{threadId:thread,turnId:id,item:{type:'agentMessage',phase:'final_answer',text:'gateway ok'}}});send({method:'turn/completed',params:{threadId:thread,turn:{id,status:'completed'}}});}
});`,
      { mode: 0o700 },
    );
    const project = await prepareWorkspace({ kind: "borrowed", directory: projectDir });
    const environment = localWorktree({ root: join(base, "leases") });
    const profile = localCodexProfile({
      environment,
      workspaces: { project },
      binary,
      accountDirectory: account,
      provider: "gpt_proxy",
      model: "gateway-test",
      authMode: "gateway",
    });
    const run = await startSwarm(
      { profiles: { peer: profile }, timeout: "10s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "one", profile: "peer", workspace: "project", prompt: "gateway turn" });
      },
    );
    const report = await run.result();
    assert.equal(report.outcome, "completed", JSON.stringify(report));
    const rpc = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.ok(rpc.some((r) => r.method === "config/read"));
    assert.ok(rpc.some((r) => r.method === "account/read"));
    assert.ok(rpc.some((r) => r.method === "turn/start"));
    const thread = rpc.find((r) => r.method === "thread/start").params;
    assert.equal(thread.modelProvider, "gpt_proxy");
    assert.equal(thread.sandbox, "workspace-write");
    assert.equal(rpc.find((r) => r.method === "turn/start").params.sandboxPolicy.networkAccess, false);

    const turnCount = rpc.filter((r) => r.method === "turn/start").length;
    const defaultProfile = localCodexProfile({
      environment,
      workspaces: { project },
      binary,
      accountDirectory: account,
      provider: "gpt_proxy",
      model: "gateway-test",
    });
    const defaultRun = await startSwarm(
      { profiles: { peer: defaultProfile }, timeout: "2s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "default", profile: "peer", workspace: "project", prompt: "must reject" });
      },
    );
    assert.equal((await defaultRun.result()).outcome, "failed");
    const afterDefault = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.equal(afterDefault.filter((r) => r.method === "turn/start").length, turnCount);

    writeFileSync(binary, readFileSync(binary, "utf8").replace("model_provider:'gpt_proxy'", "model_provider:'other'"), { mode: 0o700 });
    const mismatchProfile = localCodexProfile({
      environment,
      workspaces: { project },
      binary,
      accountDirectory: account,
      provider: "gpt_proxy",
      model: "gateway-test",
      authMode: "gateway",
    });
    const mismatchRun = await startSwarm(
      { profiles: { peer: mismatchProfile }, timeout: "2s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "mismatch", profile: "peer", workspace: "project", prompt: "must reject" });
      },
    );
    assert.equal((await mismatchRun.result()).outcome, "failed");
    const afterMismatch = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.equal(afterMismatch.filter((r) => r.method === "turn/start").length, turnCount);

    writeFileSync(
      binary,
      readFileSync(binary, "utf8")
        .replace("model_provider:'other'", "model_provider:'gpt_proxy'")
        .replace("modelProvider:'gpt_proxy'", "modelProvider:'other'"),
      { mode: 0o700 },
    );
    const threadMismatchProfile = localCodexProfile({
      environment,
      workspaces: { project },
      binary,
      accountDirectory: account,
      provider: "gpt_proxy",
      model: "gateway-test",
      authMode: "gateway",
    });
    const threadMismatchRun = await startSwarm(
      { profiles: { peer: threadMismatchProfile }, timeout: "2s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "thread-mismatch", profile: "peer", workspace: "project", prompt: "must reject" });
      },
    );
    assert.equal((await threadMismatchRun.result()).outcome, "failed");
    const afterThreadMismatch = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.equal(afterThreadMismatch.filter((r) => r.method === "turn/start").length, turnCount);

    writeFileSync(
      binary,
      readFileSync(binary, "utf8")
        .replace("modelProvider:'other'", "modelProvider:'gpt_proxy'")
        .replace("thread:{id:thread,modelProvider:'gpt_proxy'", "thread:{id:thread,modelProvider:'other'"),
      { mode: 0o700 },
    );
    const nestedMismatchRun = await startSwarm(
      { profiles: { peer: threadMismatchProfile }, timeout: "2s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "nested-mismatch", profile: "peer", workspace: "project", prompt: "must reject" });
      },
    );
    assert.equal((await nestedMismatchRun.result()).outcome, "failed");
    const afterNestedMismatch = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.equal(afterNestedMismatch.filter((r) => r.method === "turn/start").length, turnCount);

    writeFileSync(
      binary,
      readFileSync(binary, "utf8")
        .replace("thread:{id:thread,modelProvider:'other'", "thread:{id:thread,modelProvider:'gpt_proxy'")
        .replace("modelProvider:'gpt_proxy',thread:", "thread:"),
      { mode: 0o700 },
    );
    const missingTopLevelRun = await startSwarm(
      { profiles: { peer: threadMismatchProfile }, timeout: "2s", until: "initial-turns" },
      async (s) => {
        await s.spawn({ name: "missing-top-level", profile: "peer", workspace: "project", prompt: "must reject" });
      },
    );
    assert.equal((await missingTopLevelRun.result()).outcome, "failed");
    const afterMissingTopLevel = readFileSync(log, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.equal(afterMissingTopLevel.filter((r) => r.method === "turn/start").length, turnCount);
  },
);
