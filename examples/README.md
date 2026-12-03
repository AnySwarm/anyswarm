# Examples and Service integrations

The five collaboration examples demonstrate different policies built on the
public `@anyswarm/core` Runtime, Sandbox and Service APIs. Choose one mechanism,
prepare its listed dependencies, and give it a **project directory and prompt**.
A Task/Mission database, Board, chat service or Git workflow belongs to the
example that uses it.

Start with the [first SDK Harness](../docs/en/first-harness.md) for one real
Publisher and Writer, their Service handoff, a user answer and verified
artifact export. Its same default definition is used by SDK, foreground and
RPC. [HarnessSession clients](harness-session/README.md) exercise the public
protocol with a zero-Runtime fixture.

## AutoResearch showcase

[AutoResearch](autoresearch/README.md) runs equal peers through a finite
research task with shared budgets, a trusted evaluator and browser Trace
records. The guide includes the pinned FrontierCS-2 demo and a configurable
evaluator path.

[Code](code/README.md), [Personal](super/README.md), and
[HarnessSession](harness-session/README.md) are advanced SDK examples.

## Choose a collaboration example

| Directory | Coordination | Services created by the example | Facilities you supply |
| --- | --- | --- | --- |
| [subagents](subagents/README.md) · [Host](subagents/business.ts) | A root delegates to children and integrates their replies. | In-process collaboration Service. | OpenSandbox, Worker image and model endpoint. |
| [taskpool](taskpool/README.md) · [Host](taskpool/harness/harness.ts) | Agents discover and exclusively claim Tasks against a Mission Workspace. | Task/Context stores and Workspace coordination in the run directory. | Common infrastructure; optional checker/search dependencies only when explicitly configured. |
| [peermesh](peermesh/README.md) · [Host](peermesh/harness/team.ts) | Peers coordinate through Board, chat and Git. | Per-run identities, repository/channel, Board process and Service adapters. | Gitea, Mattermost, pinned Board source/Python dependencies and initialized MySQL. |
| [lead-worker](lead-worker/README.md) · [Host](lead-worker/harness/index.ts) | A Lead assigns work and integrates Worker output. | SQLite Board, scoped Git identities and adapters; optional dynamic checker service. | Gitea; Docker checker image for dynamic mode. |
| [substrate](substrate/README.md) · [Host](substrate/harness/index.ts) | Peers publish, retrieve and cite contributions. | SQLite publication Service. | Common infrastructure. The explicit FATE benchmark also needs Lean/Mathlib/checker dependencies. |

PeerMesh and Lead-Worker require an enforced network allowlist for native Git.
Use an OpenSandbox deployment configured for `dns+nft`, and verify that the
Workers can reach the configured Git origin under its platform policy. See the
[deployment requirements](../docs/architecture/16-pi-opensandbox-backend.md).

## Run an example from its directory

Prepare OpenSandbox, the Worker and a model route using
[Quickstart](../docs/en/quickstart.md). Start in an empty directory outside the
checkout. Install either the published SDK or a verified candidate archive,
then copy that installed SDK's example sources into your project. This keeps
the source and API together even when a candidate and release share a version
number. The stable example below pins `0.5.1`, which includes the `run` command;
`0.5.0` does not provide that command. Examples checked out from `main` must use
a matching source candidate rather than an older installed SDK.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:-@anyswarm/core@0.5.1}"
sdk=node_modules/@anyswarm/core
cp -R "$sdk"/examples/subagents demo
cd demo
../node_modules/.bin/anyswarm run ./project.ts --cwd /absolute/path/to/project --prompt 'Implement and verify the requested change'
```

To test a published preview instead, install `@anyswarm/core@next` with
`--save-exact` in the empty project, then copy the examples from that installed
package as above. Record the resolved prerelease version and preserve the lockfile.
The website's Next channel follows `main` and can be ahead of that package; its
bundled documentation and examples describe the installed revision.

For another collaboration mechanism, replace `subagents` in the copy command
with `taskpool`, `peermesh`, `lead-worker` or `substrate`. The copied project
resolves the SDK from its parent installation. The CLI loads TS directly, including multi-file imports and TS configuration.

For current repository sources, build the matching SDK archive from that
checkout's root first. Record its commit and SHA-256, and set the absolute
archive path before running the commands above.

```sh
npm ci --ignore-scripts
pack_dir=$(mktemp -d)
archive=$(npm run --silent pack:release -- "$pack_dir")
sha256sum "$archive"
export ANYSWARM_SDK_ARCHIVE="$archive"
```

When editing an existing example directly in this checkout, install this
archive with `npm install --no-save "$ANYSWARM_SDK_ARCHIVE"` in that example's
directory before running its TypeScript entry.

Use the example's README for its configuration and external facilities.
Run `anyswarm run /absolute/path/to/example/project.ts --prompt '…'` from
the input project to use the same editable example from elsewhere. The
CLI also includes each example's built-in name as a convenience. The host
captures the initial directory and writes outputs outside it by default.
Use `--config ./config.ts` for trusted TypeScript run configuration.

The model, executor and Sandbox environment variables are documented in
[Quickstart](../docs/en/quickstart.md). Existing scoped variables remain
fallbacks. Separate benchmarks take explicit configuration and fixtures.
See [FATE](../benchmarks/fate/README.md) and [Lead–Worker Orders](../benchmarks/lead-worker-orders/README.md).

## Export an editable Harness

```sh
anyswarm eject example --dir ./my-harness
cd my-harness
npm install
npm run start
```

Edit `business.ts` and run it again to see your own result. Export includes the
complete source and an SDK archive dependency bound to that package's contents.
Run `npm install` to install that local archive when moving the export to another
machine. `anyswarm-source.json` records source revision, SDK source, content and
archive digests. Application teams register the same source manifest for
`anyswarm eject code`, `anyswarm eject autoresearch` and `anyswarm eject super`.

## Smaller SDK tutorials

| Example | Host entry | What to verify |
| --- | --- | --- |
| [First Harness](../docs/en/first-harness.md) | [harness.ts](first-harness/harness.ts) | Publisher and Writer handoff, answer, and exact exported bytes. |
| [Parallel Swarm](../docs/en/build-your-harness.md) | [harness.ts](parallel-swarm/harness.ts) | Parallel research, peer review and synthesis through a shared Board. |
| [Notes](notes/README.md) | [main.ts](notes/main.ts) | Writer and reader share a custom Service and verify the result. |
| [Messages](messages/README.md) | [handoff.ts](messages/handoff.ts) | Two-Agent handoff and file verification with an in-process or attached HTTP Service. |
| [Persistent Board](services/persistent-board/README.md) | [run.ts](services/persistent-board/run.ts) | A replacement reader sees the original committed entry. The local adapter exports state for the Viewer. |
| [Agent Control](services/agent-control/README.md) | [main.ts](services/agent-control/main.ts) and [run.ts](services/agent-control/run.ts) | The lead creates, reads, sends to and stops its child. The Host reports the close receipt. |
| [Managed MCP and process](services/mcp-managed/README.md) | [host.ts](services/mcp-managed/host.ts) and [run.ts](services/mcp-managed/run.ts) | MCP results, owned and attached lifecycles, and original-process cleanup after Controller loss. |

The [Service examples index](services/README.md) also links the optional
[GitHub Issues](services/github-issues/README.md) and
[Mathlib Search](services/mathlib-search/README.md) providers.

Read the Host entry for Worker settings, the named registrations and each
Profile’s grants. Follow the runner for Agent input, business checks and the
close receipt. Each example's README gives its launch and evidence paths.

## Repository boundaries

Each project owns its collaboration and Services. Its TypeScript imports the
package root and uses a local ESM project entry. The CLI built-in aliases load
the bundled copies of those same entries. See the [Harness author contract](../docs/architecture/23-project-harness.md#authoring-an-example)
and the [repository migration](../docs/designs/repository-layout.md).
