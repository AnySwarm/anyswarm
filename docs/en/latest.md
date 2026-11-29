---
title: Latest (v0.3.0)
description: What's new in murm v0.3.0 — OpenSandbox SDK 1.2.1 and Kubernetes support, the unified HarnessSession contract, per-Agent session controls, and durable recovery.
section: RELEASES
order: 15
badge: v0.3.0
---

**`murm v0.3.0`** (released **2026-11-29**) focuses on **simpler setup and deployment, a unified Harness authoring and session contract, fine-grained per-Agent session controls, and opt-in durable recovery**.

| Release item | Details & links |
| --- | --- |
| **Version** | `v0.3.0` (full history in the [Changelog](changelog.md)) |
| **Sandbox backend** | Official OpenSandbox SDK `1.2.1` (local Docker · remote service · Kubernetes · custom `SandboxProvider`) |
| **Worker protocol** | `murm-core-v2` (supports Pi `1.3.0`/`1.4.0`, Codex `0.172.0`, and image-installed custom executors) |
| **Start here** | [Quickstart](quickstart.md) · [Build Your First SDK Harness](first-harness.md) |

## What's new in v0.3.0

### 1. OpenSandbox SDK 1.2.1, unified callbacks, and Kubernetes support

- **Official SDK integration**: Both local and remote connections now run through OpenSandbox SDK 1.2.1. `murm setup` persists your endpoint, credentials, and callback URL in owner-only user config shared across `setup`, `doctor`, and built-in Harnesses.
- **Single callback URL (`connection.publicUrl`)**: Each Runtime serves both Service Bridge (`/bridge`) and Model Gateway (`/model/<alias>`) from one callback origin, preserving reverse-proxy path prefixes and replacing the old dual-URL `{port}` templates.
- **Custom providers & Kubernetes guide**: Plug in any external sandbox backend via `createSandbox({ provider })`, use the pinned [OpenSandbox Kubernetes deployment guide](../../deploy/opensandbox-kubernetes/README.md), and enable packet-level allowlists with `egressMode: 'dns+nft'`.

### 2. Unified `Harness` contract & `HarnessSession`

- **Write once, run three ways**: The root `@luna-shi/murm` entry exports the standard `Harness` and `HarnessContext` contract. The same module runs in-process via `createHarnessSession()`, in the foreground CLI (`murm --harness`), and over JSONL RPC via `HarnessRpcClient`.
- **Interactive turns & user questions**: Keep runs interactive with `--lifetime interactive`, request terminal or client input with `--interaction questions` and `context.askUser()`, and inspect or control individual Agents while a run is active.
- **Standalone examples & new walkthrough**: All five built-in Harnesses can be copied into standalone directories and run against `@luna-shi/murm`. Follow [Build Your First SDK Harness](first-harness.md) for a step-by-step two-Agent handoff tutorial.

### 3. Per-Agent session controls & compaction hooks

- **`runtime.session` API**: Native Pi workers now expose `configure`, `compact`, `abortRetry`, `clearQueue`, `getState`, `getStats`, and `getMessages` for each Agent.
- **Structured context injection**: Send structured context payloads via `runtime.send()` with explicit `delivery` timing (`'append'`, `'nextTurn'`, `'steer'`, or `'followUp'`).
- **Compaction guard (`hooks.beforeCompact`)**: Register a host policy in `createRuntime()` to cap automatic compactions and cleanly stop, archive, and export an Agent before an unwanted compaction cycle (see [Agent session settings and context](agents.md#6-session-controls-and-structured-context)).

### 4. Opt-in durable recovery & `murm recover`

- **Recover interrupted runs**: Enable `persistence` in `createRuntime()` to store durable allocation ownership on the host, then resume an interrupted run on the same Linux host (within the same OS boot) via `recoverRuntime()` and reattach dynamic Services through `restoreService`.
- **Cleanup-only recovery CLI**: Run `murm recover --run-dir <dir> --config <module>` to reclaim cleanup authority, run `close()`, and confirm full archival and sandbox deletion (exits `0` only when cleanup is complete).
- **Cursor-based event streaming & probes**: Workers stream events over bounded cursor long polling, and `runtime.probeWorkerEvent()` measures end-to-end authenticated event latency without calling a model (see [Durable recovery and Kubernetes](runtime.md#6-durable-recovery-and-kubernetes)).

### 5. Expanded executors, model protocols, and large-directory transfers

- **Pluggable executors & Chat Completions**: Select verified Pi versions or image-installed custom executor adapters; Pi now supports streaming **Chat Completions** alongside Responses, and the host accepts custom trusted model transports.
- **Disk-backed transfers & smoother CLI UX**: Separate import, live-sync, and export file budgets with disk-backed chunked transfers handle larger project folders. The installer now falls back to `$HOME/.local` automatically, `murm --version` reports the installed build, and `swarm service invoke ... --help` prints required fields and derived examples.

## Upgrading from v0.2.0 (breaking changes)

> Need to maintain an existing `v0.2.0` host? See the [v0.2.0 release](https://github.com/LuNa-shi/murm/releases/tag/v0.2.0) and the [v0.2.0 host setup guide](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/en/quickstart.md).

- **Removed built-in `local-docker` and shared host mounts**: The legacy Landlock ABI 5+ / rootful `sudo` `local-docker` backend, exact byte/inode tmpfs quotas, and live shared workspace mounts have been removed from the built-in provider. Use `runtime.files` or shared Services for file handoffs, and OpenSandbox `dns+nft` for IP/port egress allowlists.
- **Worker protocol upgraded to `murm-core-v2`**: Upgrade the host CLI/SDK and Worker image together (run `murm setup` to refresh local images); older worker images fail fast on handshake with a protocol mismatch error.
- **Connection config migration**: Prefer `endpoint` over the deprecated `lifecycleBaseUrl` alias in `createSandbox()`, and migrate dual Bridge/Gateway callback URLs to a single `connection.publicUrl` (see [Sandbox migration table](sandbox.md#4-resources-and-migration-from-v020)).
- **Service CLI syntax & benchmark entrypoints**: Startup prompts now advertise `swarm service invoke <service> <operation>` (TaskPool retains its shorthand commands). Fixed Lead-Worker and FATE benchmark runners moved under `dist/benchmarks/`.

See the **[Changelog](changelog.md)** for full release history, or try the interactive **[Trace Viewer](trace-viewer.md)**.
