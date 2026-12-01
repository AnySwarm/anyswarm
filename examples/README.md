# Examples and Service integrations

The five collaboration examples demonstrate different policies built on the
public `@anyswarm/anyswarm` Runtime, Sandbox and Service APIs. Choose one mechanism,
prepare its listed dependencies, and give it a **project directory and prompt**.
A Task/Mission database, Board, chat service or Git workflow belongs to the
example that uses it.

Start with the [first SDK Harness](../docs/en/first-harness.md) for one real
Publisher and Writer, their Service handoff, a user answer and verified
artifact export. Its same default definition is used by SDK, foreground and
RPC. [HarnessSession clients](harness-session/README.md) exercise the public
protocol with a zero-Runtime fixture.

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
[Quickstart](../docs/en/quickstart.md). Each example declares its SDK dependency
on `@anyswarm/anyswarm`. You can copy the directory into a separate project and
install its dependencies from npm.

```sh
cd examples/subagents
npm install
npm run check
npm run build
npm run start -- --cwd /absolute/path/to/project --prompt 'Implement and verify the requested change'
```

For unreleased SDK changes, pack a tarball from the checkout root:

```sh
npm ci --ignore-scripts
pack_dir=$(mktemp -d)
archive=$(npm pack --pack-destination "$pack_dir" --silent)
export ANYSWARM_SDK_ARCHIVE="$pack_dir/$archive"
```

In the example directory, use `npm install --no-save "$ANYSWARM_SDK_ARCHIVE"` in
place of `npm install`, then run the same check, build and start commands.

Use the example's README for its configuration and external facilities.
Run `anyswarm --harness /absolute/path/to/example/dist/project.js --prompt '…'` from
the input project to use the same editable example from elsewhere. The
CLI also includes each example's built-in name as a convenience. The host
captures the initial directory and writes outputs outside it by default.
Use `--config` for trusted JavaScript run configuration.

The model, executor and Sandbox environment variables are documented in
[Quickstart](../docs/en/quickstart.md). Existing scoped variables remain
fallbacks. Separate benchmarks take explicit configuration and fixtures.
See [FATE](../benchmarks/fate/README.md) and [Lead–Worker Orders](../benchmarks/lead-worker-orders/README.md).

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
close receipt. Each example's README gives its build, launch and evidence paths.

## Repository boundaries

Each project owns its collaboration and Services. Its TypeScript imports the
package root and uses a local ESM project entry. The CLI built-in aliases load
the bundled copies of those same entries. See the [Harness author contract](../docs/architecture/23-project-harness.md#authoring-an-example)
and the [repository migration](../docs/designs/repository-layout.md).
