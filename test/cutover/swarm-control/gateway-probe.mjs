// Copy into an isolated installed consumer. Run with only loopback networking:
// node gateway-probe.mjs /absolute/path/to/native/codex
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { startSwarm } from "@anyswarm/core";
import { localCodexProfile, localWorktree, prepareWorkspace } from "@anyswarm/core/sessions";

assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
const binary = process.argv[2];
assert.ok(binary?.startsWith("/"));
for (const legacySelector of [false, true]) {
  const base = mkdtempSync(join(tmpdir(), "gateway-"));
  const account = join(base, "account");
  const directory = join(base, "project");
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/custom/responses")
      return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body).model);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const response = { id: "resp_local" };
    const send = frame => res.write("data: " + JSON.stringify(frame) + "\n\n");
    send({ type: "response.created", response });
    send({ type: "response.output_item.done", item: {
      type: "message", id: "msg_local", role: "assistant",
      content: [{ type: "output_text", text: "complete" }],
    } });
    send({ type: "response.completed", response });
    res.end();
  });
  try {
    mkdirSync(account);
    mkdirSync(directory);
    if (legacySelector) process.env.ANYSWARM_CODEX_PROJECT = directory;
    else delete process.env.ANYSWARM_CODEX_PROJECT;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    writeFileSync(join(account, "config.toml"), [
      'model="gpt-5.4"', 'model_provider="gpt_proxy"',
      '[model_providers.gpt_proxy]', 'name="gpt_proxy"', 'wire_api="responses"',
      'base_url="http://127.0.0.1:' + server.address().port + '/custom"',
      '[projects.' + JSON.stringify(directory) + ']', 'trust_level="untrusted"',
    ].join("\n"));
    const project = await prepareWorkspace({ kind: "borrowed", directory });
    const peer = localCodexProfile({
      environment: localWorktree({ root: join(base, "leases") }),
      workspaces: { project }, binary, accountDirectory: account,
      authMode: "gateway", provider: "gpt_proxy",
    });
    const run = await startSwarm(
      { profiles: { peer }, timeout: "15s", until: "initial-turns" },
      async s => {
        await s.spawn({ name: "one", profile: "peer", workspace: "project", prompt: "probe" });
      },
    );
    const report = await run.result();
    assert.deepEqual(requests, ["gpt-5.4"]);
    assert.equal(report.outcome, "completed");
    assert.equal(report.resources, "released");
    console.log({ legacySelector, requests, resources: report.resources });
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(base, { recursive: true, force: true });
  }
}
