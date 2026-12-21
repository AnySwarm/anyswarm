# Examples and Service integrations

Choose an example by the task and the collaboration policy you need. A normal
Harness uses one Runtime to own its Agents, private Sandboxes and authenticated
Services. The examples also retain direct Runtime scripts, Service adapters and
zero-Runtime protocol fixtures where those teach a specific API more clearly.

## Start with a real repository question

[Subagents](subagents/README.md) can prepare an engineering handoff for a real
local repository: Root delegates entry/configuration and modules/tests reading,
receives child findings, then writes a source-backed `report.md`. Replace the
question or directory to investigate your own work. There is no planted defect
or predetermined report.

```sh
anyswarm --harness subagents --cwd /absolute/path/to/project \
  --prompt 'Prepare an engineering handoff. Delegate entry points and configuration to one child, and modules and tests to another. Check their findings and write report.md with relative source paths and line ranges. Separate facts, inferences and checks not performed. Do not modify project source.' \
  --output-dir /absolute/path/to/runs
anyswarm trace --root /absolute/path/to/runs --open
```

Complete `anyswarm setup` and configure a tool-capable model first. The host
captures one input snapshot; members work in separate copies, and exported
results do not overwrite the local source. Generic Subagents reports business
acceptance as `not-run`. Inspect the contributions, citations, exported report
and original cleanup receipt. A finished model turn is not a quality verdict.

## Three levels

| Level | Examples | Purpose and facilities |
| --- | --- | --- |
| 1: first use and SDK learning | [subagents](subagents/README.md), then [first-harness](first-harness/README.md) and [parallel-swarm](parallel-swarm/README.md) | A useful repository task; authenticated Service handoff and exact bytes; fixed parallel investigation and peer review. Saved Sandbox/executor plus a model endpoint, with no additional business services. |
| 2: applications and built-in coordination | [autoresearch](autoresearch/README.md); [subagents](subagents/README.md), [taskpool](taskpool/README.md), [substrate](substrate/README.md) | AutoResearch's research/evaluator application; dynamic delegation, exclusive Task leases and Workspace integration, or an immutable citation DAG. FrontierCS-2 has substantial judge/build resources; see #337 for the configurable example and real-model evidence. |
| 3: advanced source and integrations | [code](code/README.md), [harness-session](harness-session/README.md), [peermesh](peermesh/README.md), [lead-worker](lead-worker/README.md) | Explore candidate patches, SDK and RPC questions, or integrations with Git, chat and databases. Code core development is paused. |

AutoResearch's complete application and new real-model acceptance are owned by
[#337](https://github.com/AnySwarm/anyswarm/issues/337). This examples update does
not change its evaluator, provider, resources or acceptance criteria.

Personal (`super`) is retired under [#395](https://github.com/AnySwarm/anyswarm/issues/395).
It is no longer a bundled source export. See the
[historical README](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md)
for the former application. Existing exports keep their recorded SDK and local
entry point. Start a new Harness with `anyswarm eject example --dir ./my-harness`.

## Source and verification inventory

The table records what was changed or deliberately retained in #335. Follow the
local README for full commands and evidence. “Controlled tests” describe API and
failure-path coverage, not an assertion that a new real-model run succeeded.

| Example / treatment | Input and output | Main editable source | Objective checks and limits |
| --- | --- | --- | --- |
| [subagents](subagents/README.md): retain controller; add real task recipe and full eject | Captured directory + prompt → Root's collected files and collaboration state. | `project.ts`, `business.ts`, `config.ts`, `harness/controller.ts`, `services/`, `prompts/` | Existing caller, delivery, collection and pending-cleanup tests; source/export tests. Generic acceptance remains `not-run`; [Two real repository handoffs verified](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753). |
| [first-harness](first-harness/README.md): simplify lifecycle/configuration; default no questions; add eject | Prompt + preset/explicit channel → Publisher/Service/Writer handoff and `delivery.txt`. | `harness.ts`, `config.ts`, `handoff.ts`, `session.ts` | Authenticated publication/retrieval and exact sandbox/exported bytes. Explicit SDK/RPC questions remain. Controlled regression and installed-client gates are separate from native/model evidence. |
| [parallel-swarm](parallel-swarm/README.md): configure, verify evidence, preserve receipts; add eject | Captured repository + question → three investigators, two rounds, Board findings, synthesized `report.md`. | `harness.ts`, `config.ts`, `board.ts`, `board-service.ts`, `report.ts` | Each member contributes and cross-reviews; source path/line/excerpt checks; required report export. Does not prove semantic correctness or completeness. [Two real-model runs verified collaboration and export](https://github.com/AnySwarm/anyswarm/issues/335#issuecomment-7399586208). |
| [taskpool](taskpool/README.md): retain normal Harness | Directory + Mission prompt → Tasks, exclusive Execution leases, Workspace revisions and integrated files. | `project.ts`, `config.ts`, `harness/`, `services/` | Existing lease, fencing, publication and collection tests. No independent domain checker by default: acceptance `not-run`. Stores are created locally by the Harness. |
| [substrate](substrate/README.md): retain normal Harness | Directory + question → immutable publications and references in a citation DAG. | `project.ts`, `project-config.ts`, `harness/`, `services/` | Existing publication identity/reference/idempotency and cleanup tests. Local SQLite; generic acceptance `not-run`. The FATE benchmark has its own dependencies and checker. |
| [lead-worker](lead-worker/README.md): retain heavy integration | Captured project + assignments → scoped Git branches, read feedback and Lead submission. | `project.ts`, `project-config.ts`, `harness/`, `services/` | Existing Board/Git delivery checks and package tests. Requires Gitea; dynamic checker requires its Docker image. Fixture acceptance does not establish arbitrary task correctness. |
| [peermesh](peermesh/README.md): retain heavy integration | Captured project + work window → Board/chat/Git coordination and pinned main export. | `project.ts`, `project-config.ts`, `harness/`, `services/` | Existing identity, routed input, merge and cleanup tests. Requires Gitea, Mattermost, pinned Board/Python dependencies and initialized MySQL. |
| [notes](notes/README.md): retain both entries; correct stale helper description | Project observation, or explicit fixed fact → Service handoff and reader/follow-up files. | `project.ts`, `main.ts`, `config.ts`, `notes.ts` | Actual author/read records and exact exported bytes. Shared input/report helpers come from the public SDK, not removed adjacent files. |
| [messages](messages/README.md): retain adapter and direct host | Project observation, or random handoff text → exact received file. | `project.ts`, `handoff.ts`, `handoff-config.ts`, `messages.ts` | In-process or attached HTTP Service, per-role grants and bytes. An attached service keeps its original owner; close does not stop it. |
| [agent-session.ts](agent-session.ts): retain direct Runtime script | Explicit Runtime configuration, Profile and prompt → session observations and raw stop/close receipts. | `agent-session.ts` | Demonstrates configuration, context delivery, message/stat reads and bounded waits. It is not a business acceptance Harness. |
| [services](services/README.md): retain individual adapters | Operation-specific input → Service responses/state or controlled process lifecycle. | Each directory's `host.ts`, `run.ts`, adapters and manifests | Persistent Board, Agent Control and MCP have distinct lifecycle/authorization checks. GitHub Issues needs authenticated `gh`; Mathlib Search needs its explicit provider. |
| [harness-session](harness-session/README.md), [authoring](authoring/README.md): retain fixtures | Questions/input or simple configuration → deterministic local result. | `harness.ts` and SDK/RPC clients; authoring `business.ts` | Zero Runtime: protocol and source-authoring examples, not evidence of multi-Agent execution. |
| [code](code/README.md): retain advanced application | Bounded patch work with application-specific facilities. | Local README and source manifest | Code remains an advanced SDK example. |

PeerMesh and Lead-Worker need the documented native-Git network policy in
addition to their services. They are heavy integration references, not
“zero-dependency” alternatives.

## Run an example from its directory

Prepare OpenSandbox, the Worker and a model route using
[Quickstart](../docs/en/quickstart.md). Start in an empty directory outside the
checkout. Install either the published SDK or a verified candidate archive,
then copy that installed SDK's example sources into your project. This keeps
the source and API together even when a candidate and release share a version
number. The stable example below pins `0.5.2` and uses its supported `run`
command. Examples checked out from `main` must use a matching source candidate
rather than an older installed SDK.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:-@anyswarm/core@0.5.2}"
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

### Build and eject this checkout’s source

For a released built-in, use the normal CLI alias. For editable examples, install
a matching SDK candidate outside the checkout. The new `first-harness`,
`parallel-swarm` and `subagents` eject manifests are **not included in 0.5.2**.
Until a release includes them, build or obtain a candidate from this source:

```sh
# From the candidate source checkout:
npm ci --ignore-scripts
pack_dir=$(mktemp -d)
archive=$(npm run --silent pack:release -- "$pack_dir")
sha256sum "$archive"
export ANYSWARM_SDK_ARCHIVE="$archive"
```

Record the source commit and archive digest. In an empty directory outside that
checkout, install those exact bytes:

```sh
npm init -y
npm install --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
npm exec -- anyswarm eject parallel-swarm --dir ./my-swarm
cd my-swarm
npm install
npm start -- --cwd /absolute/path/to/project \
  --prompt 'Explain the execution path, configuration and test coverage for the behavior we plan to change.' \
  --output-dir /absolute/path/to/runs
```

Common model/executor environment settings take precedence over scoped
fallbacks; setup supplies the saved Sandbox connection and executor. Explicit
`--config ./config.ts` selects the complete trusted configuration. Input files,
model credentials and output directories have separate roles: keep credentials
on the host and put Run output outside the investigated repository.

For other collaboration examples, copy the complete directory from the same
installed SDK and run its local `project.ts` with `anyswarm run`. The existing
per-example package/build route remains supported:

```sh
sdk=node_modules/@anyswarm/core
cp -R "$sdk"/examples/taskpool demo
cd demo
../node_modules/.bin/anyswarm run ./project.ts \
  --cwd /absolute/path/to/project --prompt 'Your actual task'
```

## Export an editable Harness

Use **`parallel-swarm`** to start from readable fixed collaboration, `subagents`
for dynamic delegation, or `first-harness` to learn Service handoff. Their source
manifests include the actual configuration, business/controller code, Services
and an application-author `AGENTS.md`. No export depends on a sibling example.

`anyswarm-source.json` records source and SDK content/archive identity;
`.anyswarm-sdk/core.tgz` is the local SDK dependency. Run `npm install` and use
the exported project's `npm start` to preserve that identity. Edit the visible
business source and test the changed behavior with a real question. The root
repository's maintainer `AGENTS.md` is not the downstream author guide.

`anyswarm eject example --dir ./protocol-example` continues to export the
zero-Runtime authoring fixture. Code and AutoResearch retain their own
application manifests and dependency requirements.

## Evidence handoff and remaining real runs

The new source-export/configuration/Board tests are deterministic API checks.
Installed-package checks execute copied source outside repository ancestry and
verify matching SDK bytes. Record their exact command and candidate identity in
the implementation PR. They do not substitute for native Sandbox execution.

Before publishing a new real-use Trace, run the Subagents handoff on a real
repository and a second question or directory; inspect child contributions,
Root's citations and report. Run the exported Parallel Swarm with a real model,
then change its question or visible business code and inspect the new findings.
Keep the model/executor, source snapshot, duration, artifacts and cleanup with
each Run. The owner has deferred these real-model acceptance runs; do not relabel
the website's current controlled Trace fixture as that evidence.

The [public guides](../docs/INDEX.md) and website consume these contracts under
[#358](https://github.com/AnySwarm/anyswarm/issues/358). Source code, configurations
and checks remain owned by the examples. See the
[Harness author contract](../docs/architecture/23-project-harness.md#authoring-an-example)
for the public SDK and lifecycle boundaries.
