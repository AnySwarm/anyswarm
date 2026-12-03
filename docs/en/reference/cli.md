---
title: CLI Reference
description: Complete command reference for the host AnySwarm CLI, unified environment variables, in-container swarm CLI, and repository foreground runners.
section: REFERENCE
order: 16
---

`@anyswarm/core` ships the synonymous host commands **`anyswarm`** and **`anys`**, plus **`swarm`** inside Worker containers for Service calls over the Bridge. Host aliases share installation, update, help and version behavior.

The streaming terminal, generic loader, `run` and `eject` below are available in the [current source build](../quickstart.md#build-and-install-from-source-main). See the [v0.5.0 CLI reference](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/en/reference/cli.md) for the published package.

## Host CLI (`anyswarm`)

### Commands overview

| Command | Purpose |
| --- | --- |
| `anyswarm` / `anys` | Opens the streaming composer in an interactive terminal |
| `anys -u <harness> [prompt]` | Selects a built-in, installed package, or local Harness |
| `anys -u <harness> --headless [prompt]` | Streams Session activity and the final result as JSONL |
| `anys -u <harness> --rpc` | Opens the stdio HarnessSession RPC protocol |
| `anys -u <harness> --cmd "/action [args]"` | Runs a module's standalone Slash Action |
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

### Streaming terminal

Run `anys` and type `/use <harness> [prompt]`. Use `/code`, `/super` or `/autoresearch` when the corresponding application is bundled. You can also select a trusted local file such as `/use ./harness.ts`, or a package installed in your invocation directory. `anys -u ./harness.ts "task"` selects and submits the first prompt together. `--config ./config.ts` selects trusted configuration, and `/config` and `/doctor` help diagnose startup.

On a Linux host, run `anys -u code [prompt]` in a project to edit it with one coding Agent. Ask it in chat to delegate a task when you want a child Agent to work in parallel. In an active Code session, `/diff` streams the latest paths, patch preview and retained patch location. Use `/agents` for the roster, `@<editor> <message>` to steer an active editor, and `/stop <editor>` to stop an editor. Use `/y` or `/n` for inline confirmations and `/reply <id> <answer>` for questions. [Code quickstart](../../../examples/code/README.md)

The status rows show the Run's phase, Agent counts and workspace or Harness summary above the scrolling messages. The input area stays at the bottom, with the current Harness and selected Agent in its border. Resizing the terminal rewraps the text and keeps your draft. Press Enter to submit, Alt+Enter for a newline, and Tab for command completion.

| In the composer | What it does |
| --- | --- |
| `/use <harness> [prompt]` | Switches modes. Confirm with `/y` to stop and clean up active foreground work before switching. |
| `/agents`, `/target <agent\|main>` | Lists members and their controls. Use the arrow keys and Enter to choose a target or target one directly. |
| `@agent message`, `/to agent message` | Steers that member. Use `/to agent --follow-up message` to queue a follow-up. |
| `/stop [agent]`, Ctrl+C | Stops one member or the whole Run. Ctrl+C interrupts the selected Agent turn or dismisses a pending selection. |
| `/y`, `/n`, `/reply [id] <answer>` | Answers inline decisions. Use `/approve <id>` or `/reject <id>` when multiple confirms are pending. |
| `/status` | Shows the Run and artifact paths. |
| `/trace [records-directory]` | Opens the local Trace Viewer and prints its URL. Use a directory to switch the Viewer to those records. The default foreground output root includes successive Runs. |
| `/quit` | Exits after foreground cleanup. In background observation, this disconnects the terminal and the background Session continues. You can also submit `q`. |

When stdin or stdout is redirected, `-u` automatically selects headless JSONL output. Bare non-TTY invocation prints usage guidance. Explicit `--harness H --mode foreground` and `--mode rpc` retain their transport formats. `anys run <harness> [prompt]` selects the same terminal when interactive. Plain TypeScript scripts can still receive ordinary argv. In a pipe, a local task Harness launched without arguments or with the legacy `--prompt` flag prints a single foreground JSON result. In an ejected project, `npm install` and `npm run start` use the matching project-local CLI.

A Harness can suggest slash names through `inputDescriptor.commands`. Unmatched slash input in an active terminal Session goes to its input handler as text. To provide a command before any Session exists, export `slashActions`, for example `export const slashActions = { prepare: ({ args }) => ({ prepared: args }) }`. Invoke it in the composer or with `anys -u H --cmd '/prepare example'`. See the [application module contract](../../architecture/25-foreground-tui.md).

### Personal GitHub inbox

Select `/super` in the composer, then run `/setup --repo owner/project`, `/start` and `/jobs`. Use `/ask #123 <text>` or `@router #123 <text>` for a task. The terminal displays Router questions and verified patches with Reviewer summaries. Use `/answer #123 <text>`, `/approve #123` or `/reject #123 [reason]`, or an unambiguous work ID prefix. The same actions run noninteractively through `anys -u super --cmd '/jobs #123'`. See the [Personal quickstart](../../../examples/super/README.md) for credentials, permissions, stop and export.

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
- **RPC protocol (`--rpc` or `--mode rpc`)**: emits JSONL frames on `stdout` and diagnostics on `stderr`. Wait for `ready`, then send a `run` request containing `cwd` and `prompt`.

### Session options and controls

- **Lifetime (`--lifetime task|interactive`)**: defaults to single-task `task` mode. Harnesses that support ongoing sessions (such as Subagents) accept `interactive`, keeping the session alive until a configured deadline or explicit `stop`.
- **User questions (`--interaction none|questions`)**: defaults to `none`. Set `questions` when the client can answer authorized mid-Run questions from Agents.
- **Control channel**: foreground invocations with `--prompt` start immediately; when `interactive` or `questions` is enabled, subsequent commands flow over JSONL. `--rpc` or `--mode rpc` waits for a `run` command before starting.
- **Supported operations**: `describe` (discover capabilities), `status` (read snapshot), `answer` (respond by `questionId`), and `stop` (close the Run); native member queries and controls include `agent.getState`, `agent.getStats`, `agent.getMessages`, plus `agent.configure`, `agent.compact`, `agent.abortRetry`, `agent.clearQueue`, `agent.send`, `agent.interrupt`, and `agent.stop` (each Harness and executor decides which operations are permitted). The final result records report-save status and cleanup facts separately.

### AutoResearch

```sh
anys -u autoresearch --cmd /prepare
anys -u autoresearch
```

Enter `/demo frontiercs2` in the terminal. The demo runs four equal Kimi K3 peers and shows activity and the live Trace URL in the composer. Use `@peer-2 <suggestion>`, `/interrupt peer-2` or `/stop peer-2` during the Run. To run headlessly, use `anys -u autoresearch --cmd '/demo frontiercs2'`.

Use `anys -u autoresearch --config ./research.ts "Your objective"` for a custom trusted evaluator, and `anys eject autoresearch` to export the source. [Quickstart](../../../examples/autoresearch/README.md)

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
