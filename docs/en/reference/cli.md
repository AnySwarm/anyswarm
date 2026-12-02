---
title: CLI Reference
description: Complete command reference for the host AnySwarm CLI, unified environment variables, in-container swarm CLI, and repository foreground runners.
section: REFERENCE
order: 16
---

`@anyswarm/core` ships the synonymous host commands **`anyswarm`** and **`anys`**, plus **`swarm`** inside Worker containers for Service calls over the Bridge. Host aliases share installation, update, help and version behavior.

The alias, Cockpit, `run` and `eject` below are available in the [current source build](../quickstart.md#build-and-install-from-source-main). See the [v0.5.0 CLI reference](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/en/reference/cli.md) for the published package.

## Host CLI (`anyswarm`)

### Commands overview

| Command | Purpose |
| --- | --- |
| `anyswarm` / `anys` | Opens Code / AutoResearch / Personal selection and the Swarm Cockpit in an interactive terminal |
| `anys code` / `anys autoresearch` / `anys super` | Selects the installed application |
| `anys run ./harness.ts [arguments]` | Runs trusted TypeScript source with multi-file imports and SDK dependencies |
| `anys eject <code\|autoresearch\|super\|example> --dir <target>` | Exports editable TypeScript sources and binds their SDK provenance |
| `anyswarm --version` | Prints the installed `@anyswarm/core` version |
| `anyswarm setup [--mode existing\|local] [--endpoint <url>] [--public-url <url>] [--backend pi\|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]` | Starts a managed local OpenSandbox with auto-generated credentials (`--mode local`), or validates and saves an existing service (`--mode existing`); local mode also prepares and probes the selected Worker image |
| `anyswarm doctor [--config <module>] [--smoke]` | Read-only configuration and Lifecycle auth diagnostics; pass `--smoke` for a live Pi/Codex Worker end-to-end probe |
| `anyswarm update` | Verifies, stages and activates the latest stable CLI in a managed installation. Global npm users receive an npm command for their install prefix |
| `anyswarm --harness <module> --prompt <text> [options]` | Runs a built-in, local TypeScript/ESM, or package Harness in foreground against a project directory |
| `anyswarm --harness <module> --mode rpc [options]` | Runs a Harness over JSONL `stdin`/`stdout` with `ready`, `run`, `status`, `stop`, and member controls |
| `anyswarm recover --run-dir <dir> --config <module>` | Performs cleanup-only recovery on a durable Run under same-host, same-boot ownership and prints the receipt |
| `anyswarm trace [--root] <runs-dir> [--port 8787] [--open]` | Starts the built-in browser [Trace Viewer](../trace-viewer.md) on `127.0.0.1` |

### Swarm Cockpit

Run `anys` in a terminal and select an application. If its application module is absent in the installed candidate, the selector reports that integration is pending. F6 opens configuration, setup and doctor. Select an existing backend for setup, or choose a trusted TypeScript configuration. Initial prompt submission starts a Run. Code can continue taking inputs through its interactive Harness, AutoResearch can run a finite task with `--prompt`, and Personal supplies its application-owned background observer.

F1 shows Run/input details, F2 members and their output, F3 results/cleanup, F4 questions and F11 live Service state. F6 selects a member, F7 opens its supported controls, F5 submits business input and F8 explicitly stops the Run. F9 reconciles unknown operations using their original request identity. F12 starts the local Trace Viewer after confirming its records directory and displays its URL. Small terminals switch between the same views. The editor supports Chinese text and bracketed paste, Enter submits, Alt+Enter adds a newline and Escape retains the draft.

A member control targets its stable Agent ID, including dynamic descendants. `interrupt` reports actual execution interruption, `send` with steering follows the executor's delivery semantics, and `stop` also informs the Harness scheduler. Unsupported operations show their reason. Service summaries and tables are data-only views of public JSON, polled every two seconds. Failed reads show their reason and last collection time while member controls remain available.

Ctrl+C stops an owned foreground Run and waits for cleanup. `q` asks before stopping active foreground work. For a Personal application exposing its background observer hook, `q` and Ctrl+C disconnect observation while the app keeps its background process. F8 explicitly stops observed work. The Result view displays business outcome and cleanup separately.

Non-TTY calls that select the TUI exit 2 with explicit foreground/RPC guidance. Use `--help` for side-effect-free help. Open a trusted custom Harness with `anys run ./harness.ts --mode tui` or `anys --harness ./harness.ts --mode tui`. Both accept `--config ./config.ts`. SDK imports perform no terminal I/O.

If switching Harnesses fails, use F6 to select a working Harness before pressing F5 to start. A task Harness run as `anys run ./harness.ts` prints its JSON result to stdout and diagnostics to stderr. Use an explicit `--prompt` if a task Harness prompts on the Node stdin stream while loading. For a plain TypeScript script, prompts appear on stdout before it receives input. In an ejected project, run `npm install` and `npm run start` to use the matching project-local CLI.

### Running Harnesses (`anyswarm --harness`)

```bash
# Foreground run against the current directory
anyswarm --harness subagents --prompt "Fix the parser and add regression tests"

# Explicit target directory, custom config module, and output root
anyswarm --harness taskpool \
  --cwd ./my-project \
  --config ./taskpool.config.ts \
  --output-dir ./runs \
  --prompt "Resolve all failing unit tests"

# Local custom TypeScript Harness module
anyswarm --harness ./review-harness.ts --prompt "Audit error handling"

# JSONL RPC mode (send {"id":"1","operation":"run","input":{"cwd":"...","prompt":"..."}} after ready)
anyswarm --harness subagents --mode rpc --output-dir ./runs
```

- **Built-in Harness names**: `subagents`, `taskpool`, `peermesh`, `substrate`, `lead-worker`, `notes`, `messages`.
- **Module resolution**: pass a built-in name, an explicit `.ts` / `.mts` or ESM path, or an installed npm package name (resolved from the invocation directory).
- **RPC protocol (`--mode rpc`)**: emits JSONL frames on `stdout` and diagnostics on `stderr`. Wait for `ready`, then send a `run` request containing `cwd` and `prompt`.

### Session options and controls

- **Lifetime (`--lifetime task|interactive`)**: defaults to single-task `task` mode. Harnesses that support ongoing sessions (such as Subagents) accept `interactive`, keeping the session alive until a configured deadline or explicit `stop`.
- **User questions (`--interaction none|questions`)**: defaults to `none`. Set `questions` when the client can answer authorized mid-Run questions from Agents.
- **Control channel**: foreground invocations with `--prompt` start immediately; when `interactive` or `questions` is enabled, subsequent commands flow over JSONL. `--mode rpc` waits for a `run` command before starting.
- **Supported operations**: `describe` (discover capabilities), `status` (read snapshot), `answer` (respond by `questionId`), and `stop` (close the Run); native member queries and controls include `agent.getState`, `agent.getStats`, `agent.getMessages`, plus `agent.configure`, `agent.compact`, `agent.abortRetry`, `agent.clearQueue`, `agent.send`, `agent.interrupt`, and `agent.stop` (each Harness and executor decides which operations are permitted). The final result records report-save status and cleanup facts separately.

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
