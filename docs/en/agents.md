---
title: Agents, Profiles and Codex
description: Agents, Profiles and Codex · AnySwarm Program SDK
section: PROGRAM SDK
order: 7
---

Map each role to a Provider and Executor. A trusted script may call the scoped AgentPort directly. A supervised process sends JSON lines. An optional [Codex session](../../examples/swarm-program/codex.ts) resumes a read-only thread per member across revisions and writes the answer to a fixed authorized topic. It uses the configured external account and can incur charges.

The [deployment guide](../architecture/31-program-cutover.md) explains isolation, artifact and model budget limits.

The two-reviewer example collects each reviewer’s replies across pages. A page is limited to 64 KiB. While `hasMore` is true, pass `through` as the next `after` cursor and use a new request ID.

[Tool-enabled sessions](expressiveness.md) let a member call authorized operations during its turn and use the results. Choose Codex, Pi, DSH or FreeHand, supply a model route and attach the execution environment separately. The existing read-only Codex adapter keeps its fixed output contract.

## Limit a member’s tools

In the development [Swarm Program API](swarm-program.md), pass a selection such as `use: [board.only("read")]` to `spawn`. The Host checks the profile ceiling. A workspace name selects a prepared project or a deployment-defined provider and executor. It cannot supply a filesystem path.

New managed declarations and MCP tools validate object inputs, nested properties, required keys, additionalProperties booleans, arrays with items and primitive types. Unknown schema keywords fail during preparation. Existing routed adapters retain their own validators. A Profile can require a receipt at the session or client boundary. Native sessions attest the session handshake. A client receipt requires an executor that explicitly supports it.

## Attach a Python Judge

Use this development package in a trusted Node 24 project. Install the optional MCP client in that project. Save the example as `judge.mjs` and run `JUDGE_URL=http://127.0.0.1:8000/mcp node judge.mjs` against an existing Streamable HTTP endpoint offering a read-only `check` tool with a string field named `text`. It must return structured content or a single JSON text item. Adjust the arguments to the actual service schema.

```sh
npm install @modelcontextprotocol/sdk@1.32.3
```

```js
import { mcp, startSwarm } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const judge = await mcp(process.env.JUDGE_URL, { check: 'read' });
const peer = {
  provider: localProvider(),
  externalControl: true,
  executor: scriptExecutor(async port => {
    const [{ medium }] = await port.bindings();
    const result = await port.invoke(medium, 'check', { text: port.self.id }, { requestId: 'check' });
    console.log(result.value);
  }),
};
let members;
const run = await startSwarm(
  { profiles: { peer }, timeout: '1m', until: 'initial-turns' },
  async s => {
    members = await s.spawn({ name: 'peer', count: 4, profile: 'peer', use: [judge], prompt: null });
  },
);
await run.ready();
const report = await run.result();
console.log(report.outcome, report.resources, report.operations);
```

To give each script a private working directory, import `directoryProvider` from `@anyswarm/core/process` and set `peer.provider = directoryProvider({ root: absolutePrivateRoot })` before starting. Use a fresh absolute directory with mode 0700. This reserves private leases. A script still runs in the Host process. For working copies with a separate native process use `localWorktree({ root, repository, revision })` from `@anyswarm/core/sessions` as the environment of `sessionProfile`. See [execution environments](expressiveness.md) for Docker and OpenSandbox.

To retire one member while the rest continue, omit `until`, call `await run.stopAgent(members[0])` after readiness, inspect the stop receipt and use `await run.stop()` after checking the remaining results. The Judge stays online. A stopped fixed batch cannot count as a successful batch.

For a write service use `await mcp(url, { submit: 'write' }, { status: 'status' })` and invoke `submit` with a stable request ID. The service must store the MCP request metadata field `anyswarm/operationId`. Its operator-only status tool accepts `{ operationId }` and returns the same ID, a nonempty `receiptRef`, `state: 'confirmed'` and `effect: 'committed'` or the pair `rejected` and `not_committed`. Omit the status option if unsupported. After `run.result()`, inspect `report.operations`, select the relevant member and turn and call `await run.lookup({ operationId })`. Run `await run.reconcile()` to recheck pending operations. Preserve unknown writes and their IDs. Resubmitting a write can duplicate the effect. The policy and its lookup table live in this process.

If the initial tool connection fails, the next independent call can reconnect. No failed write is automatically sent again. Status replies may omit `target`. If present, it must match the original Medium, including Run, kind, ID and generation. Once the cleanup window ends, late status replies cannot override a later reconciliation. Inspect the updated report before acting on an unresolved ID.

## Share live files locally

Use separate absolute paths for the private lease registry, managed storage and source. Supply native settings and register worker in profiles. Review every relative seed filename and its contents. Omit seed to start empty.

```ts
import { localWorktree, prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';

const project = await prepareWorkspace({
  kind: 'managed', root: dataRoot,
  seed: { directory: repoRoot, files: approvedFiles },
});
const worker = sessionProfile({
  environment: localWorktree({ root: leaseRoot }), settings, workspaces: { project },
});
// Inside the Program
await s.spawn({ profile: 'worker', name: 'peer', count: 4, workspace: 'project', prompt: goal });
```

Save project.id. Reopen with `prepareWorkspace({ kind: 'managed', root: dataRoot, id })`. The Host can edit project.directory between members. For direct edits to a trusted dirty checkout use `{ kind: 'borrowed', directory: repoRoot }`. Changes immediately affect user files. Private homes under the same UID provide no security boundary. Omit workspace for private projects. Native tool permissions remain separate. Writes can overlap and do not wake peers. Check inventory.projects and reconcile pending resources before reusing the project. Released compute leaves data intact. Never assume a stopped member can export a stable tree or recover its process.

## Run the same Program on Docker

The [four-peer example and image instructions](../../examples/swarm-program/workspace/README.md) use one live project and replace the first finisher. With a managed project, change only the deployment. Import `dockerEnvironment` from `@anyswarm/core/sessions`, set `environment: dockerEnvironment({ root: leaseRoot, managedRoot: dataRoot, image })` and select the session command installed in the image.

Use a same-host Linux Docker daemon via its default Unix socket with UID/GID 1000 on both sides. Use separate private roots and an image with the updated relay. Each container sees only the shared data at /project and keeps its own HOME, /tmp and /workspace. Keep credentials and Git administration outside the shared tree. The Host retains the files at project.directory after cleanup. Concurrent writes can overlap. Persistence does not restore a destroyed process. Borrowed projects are local only. OpenSandbox retains its private default.

For shared Pi sessions the built-in worker replaces literal project, private HOME, OS account home and client installation prefixes in outgoing request text. This does not prevent a shell tool from disclosing other data. Check other native clients' own context generation before using sensitive checkouts.

A borrowed directory recognized as managed uses its original writer lock. For shared DSH, FreeHand and Codex sessions the worker replaces known project and home prefixes after the client assembles each explicit Responses request, including tool replies and resumed history. File operations still use the real directory. Codex and ACP children inherit the member’s temporary directory. Retry pending cleanup with reconcile before starting a successor.

Rebuild the Docker relay image with the current SDK for long commands. Heartbeats keep quiet tasks connected without changing their deadline. If a container exits, the Host verifies ownership and terminal state before release. A missing network before creation can be corrected and retried in a new Run after cleanup. Retain registries for any unresolved requests.


Local signed-in Codex uses `localCodexProfile` on a trusted local Environment. It references the selected account in place, verifies the actual sandbox, declines approvals and never forwards credentials to Docker. See [the live guide](live-swarm.md) for provider/model selection and shared same-UID boundaries.
