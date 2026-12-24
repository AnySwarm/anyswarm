---
title: CLI Reference
description: Complete command reference for the host AnySwarm CLI, unified environment variables, in-container swarm CLI, and repository foreground runners.
section: REFERENCE
order: 16
---

The host command is `anyswarm`. Run it without arguments for Quickstart, or add
`--help` to a command for its options. The Worker image separately supplies
`swarm` for Agent calls to Services over the Bridge.

## Host commands

| Workflow | Commands |
| --- | --- |
| Prepare and verify local execution | `anyswarm setup`, `anyswarm doctor --smoke` |
| Upgrade the installed CLI | `anyswarm update` prints the npm command for the current global installation. Run the printed command from the same Node/npm environment. |
| Run an editable Harness | `anyswarm run ./project.ts --cwd ./input --config ./config.ts --prompt "Inspect the project"` |
| Run a built-in Harness or connect a client | `anyswarm --harness subagents --prompt "Read README.md" --output-dir ./runs`, or `anyswarm --harness subagents --mode rpc` |
| Export source and the exact SDK | `anyswarm eject example --dir ./my-harness` |
| Inspect records or recover pending cleanup | `anyswarm trace --root ./runs --port 8787 --open`, `anyswarm recover --run-dir <dir> --config <module>` |

`anyswarm --version` prints the installed package version. See [Quickstart](../quickstart.md) for local setup, explicit existing OpenSandbox connections and npm installation.

<span id="freeswarm-from-an-existing-session"></span>

## Run local agents on a task

Use a trusted project on Linux or macOS and Node 22.19+ (24 recommended). Local Codex and Pi use the corresponding executable and its configured login. These modes do not require Docker or the AnySwarm model gateway. Each member can use model quota and edit files immediately. Check your working changes first.

Install the CLI once, then run commands from the intended project directory. Never put credentials in a goal.

```sh
npm install -g @anyswarm/core@latest
```

### Try a run

```sh
# In the project. Requires a working Codex installation and jq for this example.
run=$(anyswarm start --agents 2 --max-agents 4 --time 15m "Reproduce and fix parser regressions. Preserve my changes." | jq -er .run)
anyswarm list "$run"
anyswarm send "$run" "Leave the tokenizer to me. Recheck any earlier edits there."
anyswarm spawn "$run" --workspace worktree "Try the alternative fix. Run the parser suite."
anyswarm inspect "$run" --member a3
anyswarm send "$run" --member a1 "Share the failing test in the scratch directory."
# Interrupt only if this turn is still running. Send again to continue.
anyswarm interrupt "$run" --member a1
anyswarm stop "$run" --member a3
anyswarm close "$run"
```

Commands also accept the explicit `anyswarm swarm <action>` form. Each command prints JSON. Keep the run ID. Use `anyswarm list` in the same directory for discovery and `anyswarm list "$run" --watch` for a live view. Ctrl-C on the watcher leaves the run alive. A start receipt shows reserved slots. Check for failed admissions and use inspect for the latest member output. A received message or idle session says nothing about test success. Check the actual diff and rerun validation before accepting a candidate.

- `create "goal"` starts empty. `start` defaults to two peers, `spawn` adds one by default. Use `--agents N` to change either count. `--max-agents N` sets a ceiling on open slots (default 6, maximum 32). Explicitly stop idle or failed peers to free slots.
- Choose the backend, `--model`, optional `--time 30m` (ms, s, m or h) and `--max-tokens N` on start/create. Only Codex and Pi support token thresholds. Usage arrives after model work, so parallel turns can overshoot. This provides no currency guarantee. Without a deadline or threshold the controller stays open until closed. Set a deadline for unattended work.
- Set `--workspace shared|worktree` at start/create or override it per spawn on Codex and Pi. The default shared directory is live, including uncommitted edits. There are no edit locks or automatic resets. An isolated worktree copies ordinary tracked and nonignored untracked working files at each spawn, including dirty edits. It requires a commit and a complete checkout without links or conflicts. It excludes ignored untracked files and submodule contents. Copies made at different times can differ. Review the candidate in the returned directory, including pre-existing changes. Keep wanted work before manually removing a candidate with `git worktree remove <path>`.
- A broadcast updates `coordination/GOAL.md` for future peers and sends an instruction to current peers. Check each delivery and its accepted revision. A targeted send keeps the common goal intact. Use `--request-id <key>` on spawn, send, interrupt, stop or close to replay the same control request during a run. Reconcile uncertain outcomes with list/inspect before trying a different key. After a failed stop check cleanup and retry with a new key.
- Local state under `~/.anyswarm/native/<run>/` includes goals, output excerpts and private controller metadata. Treat it as sensitive. The controller is local to this OS account. Do not share the private directory. `unreachable` means the record is stale. Check owned processes and external workers before starting over. Closing preserves working files, candidate trees and the record. No automatic merge, rollback, parent-chat notification or restart is implied.

A new send clears the prior answer. Check `outcome` for interruption or settlement and verify actual work. Orca may return `delivery: "started_fresh"` with the old and new session IDs when it cannot resume. Treat this as lost context and resend essential constraints. If `storageError` appears, verify cleanup directly in the host. A retained Orca terminal or unconfirmed shutdown requires reconciliation before retrying close.

### Execution backends and control endpoint

| Backend | How to use it | Limits |
| --- | --- | --- |
| Codex | Default. Fresh app-server threads use local configuration. Specify a model to override the local default. | No parent history or guaranteed entry in the parent subagent UI. Honors local `read-only`, `workspace-write` or `danger-full-access`. With full access, each peer can access files outside its worktree. Use only in trusted projects. Approval requests are declined. |
| Pi | Add `--backend pi` to start or create. The CLI uses Pi's local configuration. | Requires a working Pi installation. Select `--model` explicitly when you need a specific model. |
| Orca | From the issue coordinator in Orca, start with `--backend orca`. It creates Orca-managed Codex workers. | Current worktree only. Use send or stop. No turn-only interrupt or token threshold. |
| OpenSandbox | Explicit `--backend sandbox` with [configured provider](../sandbox.md), Git checkout and gateway environment below. Set `ANYSWARM_MODEL_ID` or `--model` even for Pi. Inspect the export path in the stopped member’s output under `coordination/sandbox-<member>/`. | Sends tracked working files to private snapshots. Review them for secrets first. Omit workspace and token limits. Inspect the exported project after stop. No live sharing. |

Advanced clients can connect to the standalone stdio MCP control endpoint with `anyswarm swarm mcp`. It exposes the local lifecycle controls independently of any packaged host integration. Start it in the intended project directory and check the directory returned by `swarm_list` before starting a run. The same workspace, permission and quota limits apply.

## Run a Harness

Pick a built-in name, an explicit TypeScript or ESM module, or an installed npm
package resolved from the invocation directory. Built-ins are `subagents`,
`autoresearch`, `taskpool`, `peermesh`, `substrate`, `lead-worker`, `notes` and
`messages`. The project defaults to the invocation directory. `--config`
selects a trusted module and `--output-dir` selects the Run records root.
Set `--cwd` to capture a different project.

A one-shot Run starts from the supplied prompt. `run` supplies a default prompt
when a source Harness is launched without one. On a terminal, stdout shows Run
and Agent milestones, visible Service changes, exported artifact paths, cleanup,
and the command to view Trace. Redirect stdout for a single JSON result or
launch error. Source and Harness diagnostics go to stderr. `run` also executes
ordinary trusted source scripts with their original arguments.

For multiple turns, start `--mode rpc`, wait for the JSONL `ready` frame, and
send a `run` request with `cwd` and `prompt`. Use `--lifetime interactive` if
the Harness supports it and `--interaction questions` if the client can answer.
The stream carries replies, events and the final result on stdout. Use
`describe` for available controls and `stop` to initiate cleanup. [HarnessSession example](../../../examples/harness-session/README.md)

The editable templates are `example` (authoring), `first-harness`, `parallel-swarm`, `subagents`, `code` and `autoresearch`. See [complete use cases](../../../use-cases/README.md) for applications distributed as source directories.

After ejecting, run `npm install` inside the export and start the editable
entry with its local CLI, for example `npm run start -- --prompt "Inspect the project"`.
See [Code](../../../use-cases/code/README.md) for an advanced SDK example.

Personal (`super`) has been retired from this package under
[#395](https://github.com/AnySwarm/anyswarm/issues/395).
`anyswarm eject super --dir ./my-super` fails before creating the target directory
or any parent directory. Existing exported Personal projects must retain their
recorded SDK archive and use their project-local CLI. This cleanup does not
migrate their source, SDK, or saved state. For a new Harness, use
`anyswarm eject example --dir ./my-harness`. The
[historical Personal source](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md)
is available for reference.

### AutoResearch

AutoResearch is the non-interactive research showcase. It starts equal
peers in private Sandboxes, coordinates them through the research Service,
and records train, candidate and final evidence for [Trace Viewer](../trace-viewer.md).

```sh
anyswarm --harness autoresearch --config ./research.ts --prompt "Your objective" --output-dir ./runs
```

Use [the AutoResearch guide](../../../use-cases/autoresearch/README.md) to prepare the
pinned FrontierCS-2 demo or export and edit the Harness.

## Unified environment variables

Built-in CLI Harnesses (`subagents`, `taskpool`, `notes`, `messages`) share one consistent set of host environment variables (explicit configuration takes precedence over process environment and the saved connection):

| Variable | Default | Purpose |
| --- | --- | --- |
| `ANYSWARM_MODEL_URL` | *(required)* | Streaming OpenAI Responses-compatible endpoint ending in `/v1/responses` |
| `ANYSWARM_MODEL_TOKEN` | *(optional)* | Upstream bearer token kept strictly on the host Model Gateway |
| `ANYSWARM_MODEL_PROVIDER` | `openai` | Model provider name for Pi/Codex routing (any custom provider supported) |
| `ANYSWARM_MODEL_ID` | `gpt-5.4` *(Pi)* | Model ID sent to the upstream endpoint (required when `ANYSWARM_EXECUTOR=codex`) |
| `ANYSWARM_EXECUTOR` | `pi` | Executor backend: `pi` or `codex` |
| `ANYSWARM_WORKER_IMAGE` | Current SDK local Worker | Explicit compatible Worker supplied by the operator |
| `OPEN_SANDBOX_ENDPOINT` | `http://127.0.0.1:8080/v1` | OpenSandbox Lifecycle endpoint, overriding the connection saved by `anyswarm setup` |
| `OPEN_SANDBOX_API_KEY` | *(saved connection)* | OpenSandbox management credential |
| `ANYSWARM_RUNTIME_PUBLIC_URL` | *(saved/local discovery)* | Shared Sandbox-reachable Runtime callback URL (supports reverse-proxy prefixes) |
| `ANYSWARM_ADVERTISE_HOST` | *(local discovery)* | Advanced callback host override |

> `PeerMesh`, `Substrate`, and `Lead-Worker` require additional facility variables (such as Gitea, Mattermost, Board MySQL DSN, or Lean paths). See their individual pages under [Harnesses](../harnesses/index.md).

## Container CLI (`swarm`)

Inside every Sandbox, `swarm` communicates with the host Service Bridge using Core-injected protected environment variables (`ANYSWARM_BRIDGE_URL`, `ANYSWARM_BRIDGE_TOKEN`, `ANYSWARM_BRIDGE_CONTRACT_VERSION=2`):

```bash
# Discover permitted Services and inspect full JSON schemas
swarm service list
swarm service view <service-id> --json

# Invoke a permitted operation (named flags, --input file, or --stdin)
swarm <service> <operation> --input payload.json --request-id <unique-id>
swarm <service> <operation> --stdin --request-id <unique-id>
swarm service invoke <service-id> <operation> --input payload.json --request-id <unique-id>

# Built-in agent Service (when granted in Profile.services.agent)
swarm agent spawn --profile worker --text 'Audit src/parser.ts' --fork true --request-id child-1
swarm agent get <agent-id>
swarm agent send <agent-id> --text 'Focus on error paths' --mode steer --wake-if-idle false --request-id steer-1
swarm agent stop <agent-id> --request-id stop-1
```

`swarm service invoke` writes a `ServiceReply` to stdout and exits 0 for `ok: true` or 1 for `ok: false`. Read `.result` for the business value. Use `.meta` to identify the Bridge attempt and outcome when available. Named compatibility commands keep their historical output and exit conventions.

### `swarm` exit codes

| Exit code | Meaning |
| --- | --- |
| `0` | Operation succeeded |
| `1` | Transport, Bridge, or Service runtime error |
| `2` | CLI syntax or JSON Schema contract error |
| `3` | Checker completed successfully with a business fail verdict (`fail` / `failed` / `source_failure` / `mathematical_failure` / `incorrect`) |

## Repository foreground runners (from source)

When working directly inside a built `anyswarm` source checkout, two additional developer scripts drive configured `taskpool` or `peermesh` fixtures over JSON-line `stdin` (`status`, `kickoff`, `input`, `wait`, `stop`) and inspect saved reports offline:

```bash
node dist/scripts/run-harness.js --config <host-config.ts>
node dist/scripts/read-harness-result.js --run-directory <dir> --runtime-id <id>
```

`runInput`, `runWithReport` and the legacy `readHarnessResult` reader are available from the `@anyswarm/core` package root.

## `anyswarm recover` (durable cleanup recovery)

```bash
anyswarm recover --run-dir /private/runs/original-runtime-id --config /private/recovery.ts
```

The config module default-exports either the original Runtime options object or a zero-argument async factory returning it. This command performs cleanup-only recovery, calls `close()`, prints the receipt, and exits `0` only when cleanup completes. Recovery requires same-host, same-boot exclusive writer ownership and matching durable persistence settings; unresolved resources remain tracked in the ledger until reconciliation confirms stop and deletion. Retry failed required exports before the reported `expiresAt`. See [Runtime durable recovery](../runtime.md#6-durable-recovery-and-kubernetes).
