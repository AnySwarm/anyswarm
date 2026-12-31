---
title: Changelog
description: Release history for @anyswarm/core, including unreleased changes and published versions.
section: RELEASES
order: 16
---

All notable changes to **AnySwarm** (`@anyswarm/core`) are tracked here and in the repository's [`CHANGELOG.md`](../../CHANGELOG.md). For the current install commands, see [Releases](latest.md).

## Unreleased

## v0.8.0

- **Breaking**. Port Runtime and Harness applications to the single Program Host. Build policies and media, bound activations, reconcile uncertain operations and verify offline records. See [installation and migration](latest.md).
- Share a borrowed or managed project, including supported same-host Linux Docker deployments. Reconnect through CLI and MCP, revise goals and check writer exit before replacement.
- Use signed standalone Codex on macOS with restricted root text tools, explicit write permission and a 64 KiB UTF-8 limit. Content checks compare full text. Shell commands are unavailable.

- Run the offline [AutoResearch migration](../../examples/swarm-program/autoresearch-migration/README.md) and verify four calls plus the final append against the Record. C52's final score remains unknown. No model or official checker runs.
- Select a configured Linux Codex Gateway provider explicitly. Optionally restrict shell access to a Host-selected project with a dedicated account, pinned client and loopback Responses service.
- Bound retries during concurrent database initialization and preserve individual close receipts during startup. A confirmed explicit interruption stays cancelled even if the executor fails during abort. An unconfirmed stop keeps its control receipt pending and preserves known outcomes.

## v0.7.0

- Keep cleanup ownership after failed starts, cancel pending sandbox preparation, and surface unavailable controllers, interrupted turns and Orca session replacements.

- Choose free exploration, joint repair, independent candidates or split review in Codex, Claude Code and Pi. Support DSH 0.2.2-rc.5 and 0.3.0-rc.2. Package the Pi extension separately and inspect workspace agents in an optional Orca panel. Pi preserves multiple reply blocks, and Orca can recover worker reports from matching task records.

- Start and steer a local FreeSwarm from the CLI, Codex plugin or Pi extension. Add members in the current checkout or a separate Git worktree, monitor usage and keep candidates after closing. Codex peers honor local `read-only`, `workspace-write` and `danger-full-access` settings. Includes an Orca worker adapter, a DSH profile bundle and opt-in OpenSandbox snapshots.

- AutoResearch exports a two-machine OpenSandbox example and supports up to 32 peers. Custom Sandbox Providers can reuse the authenticated transport through `createOpenSandboxManager()`.

## v0.6.1

- Trace Viewer adds a Canvas 2D multi-scale timeline density view, semantic deduplication with Raw track toggles, and a universal Services Sankey tab visualizing recorded Service calls and Agent capabilities.
- Local Worker Docker builds allow up to 30 minutes and report the Docker build deadline explicitly when setup times out.
- Restructured bilingual documentation with dedicated Coding Agent setup runbooks (`SETUP.md` / `SETUP.zh.md`), an end-to-end AutoResearch SDK walkthrough, and a four-step Harness Design Guide.

## v0.6.0

- Export complete, editable Subagents, First Harness and Parallel Swarm projects with the matching SDK. Parallel Swarm checks independent contributions, cross-author review, input citations and report delivery. These checks leave semantic correctness for the reader to assess.
- Run editable TypeScript Harnesses on Node 26, including enums. CI smoke-tests the same installed archive on Node 22.19, 24 and 26.
- Reproduce the repository handoff using a pinned p-limit input and explicit limits. The free browser replay shows the three Agents, their recorded activity and the original exported report.
- Trace keeps file previews and Copy usable across pages, makes inspector controls reachable on small screens and filters supported credential fields in static exports.
- Doctor and Subagents agree on Pi Responses and Chat Completions configuration. Linux managed setup reports incompatible rootless Docker versions before image preparation.

- AutoResearch ships an editable two-peer FrontierCS-2 case with backend and model setup checks, shared budgets, official final evidence and candidate hash verification in Trace Viewer.
- Source Harness RPC resolves missing JavaScript file URLs to their TypeScript author files and keeps recognized startup errors visible to clients. Existing compiled JavaScript retains precedence.
- One-shot terminals show the final business string or JSON result once, with safe multiline rendering and a bounded preview; piped JSON and saved reports retain their existing contract.
- Trace defaults to the standard Harness state directory, waits for a missing root, discovers saved Harness reports without Runtime traces, and refreshes the Run list automatically. A uniquely matching Runtime replaces the list row while existing report links and complete recorded results remain readable.
- `createSandbox()` snapshots connection settings without enumerating host interfaces. Runtime creation applies explicit callback options and that snapshot before automatic discovery. Setup and doctor honor supported callback addresses and report unavailable network inspection separately from configuration import failures.
- CI and Release verification exercise a preserved candidate archive, including installed CLI and editable-export checks. npm publication also verifies the public download and fresh SDK/CLI installations.
- Maintainers can publish explicit `next` previews without advancing npm `latest` or changing the checkout's formal version.
- The default guides are pinned to a verified release; the `next` documentation follows development, with separate navigation, search and example downloads.
- Contribution and development guides now explain the PR, candidate, preview and formal release workflow.
- Added a bilingual homepage, standalone Blog and Changelog, and a browser Trace replay entry.

## v0.5.2

- The host CLI opens with Quickstart. Replace terminal aliases with `anyswarm --harness <name> --prompt <text>` for one-shot work or `--mode rpc` for multiple turns. One-shot Runs show milestones and a Trace command on a terminal. Code and Personal are available as editable SDK examples. [CLI reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/cli.md)
- Install the CLI with npm. The homepage and Quickstart offer one command. npm owns upgrades and removal, and `anyswarm update` displays the command for the active prefix.
- Setup and doctor default to local OpenSandbox, detect the installed backend and Docker, and reuse saved local settings. Checking a remote service requires explicit existing mode.
- The host command is `anyswarm`. Replace `anys` in commands and scripts. Worker images supply their internal `swarm` command. Existing script-managed installations can switch after their old links are cleared. [Upgrade instructions](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/quickstart.md)

## v0.5.1

- AutoResearch runs four equal Kimi K3 peers on the official FrontierCS-2 demo and shows research activity in the terminal stream and in live Trace. Configure a trusted evaluator for your project or export the editable Harness. [CLI reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/cli.md#autoresearch). See [#337](https://github.com/AnySwarm/anyswarm/issues/337) for real-model acceptance with GPT-6.1 Sol.
- Personal receives GitHub requests in a detached Router-led Harness with inline decisions and per-work Draft PR approval.
- Native macOS setup with Docker Desktop uses the selected Pi or Codex installation and supports exact version pins.
- On Linux, run `anys -u code` to edit the current project with one Agent and delegate in chat when needed. Inspect patches and answer questions in the shared terminal, or export the application with `anys eject code`. [CLI reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/cli.md)
- The installed `anys` alias opens the same streaming composer as `anyswarm`, with generic Harness selection, inline decisions and per-member controls. `anys run` loads TypeScript sources and `anys eject example` exports an editable Harness with its SDK candidate. [CLI reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/cli.md).
- The homepage offers global npm and shell installation for the CLI and links to SDK installation separately. The public package lock excludes checkout-only dependencies. [Quickstart](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/quickstart.md).

## v0.5.0

- The SDK is available on npm as [`@anyswarm/core@0.5.0`](https://www.npmjs.com/package/@anyswarm/core/v/0.5.0). Update the project dependency and imports together. The first managed CLI upgrade across the package rename uses the official installer with the existing prefix.
- Register operation interfaces backed by in-process, HTTP, MCP or external CLI providers. Pi supports direct, code and CLI tool modes. Move Profile `prompt` to `addedSystemPrompt` and `session.tools` to `tools`. Runtime manages a single Service instance and Trace Viewer shows exported state. [Services guide](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/services.md).

## v0.4.1

- The [GitHub release archive](https://github.com/AnySwarm/anyswarm/releases/tag/v0.4.1) contains the v0.4.1 SDK under its original name, `@anyswarm/anyswarm`. Existing v0.4.0 CLI installations can migrate once through the official installer.

- Add atomic `anyswarm update` for managed CLI installations. Global npm users can switch once with the official installer. SDK projects select their own dependencies.
- Linux setup and the SDK build Workers locally from the selected installed Pi or Codex. Repeated setup reuses or restarts its managed OpenSandbox service.
- Remove `anyswarm init`. Running `anyswarm` without arguments displays help. Both author tutorials use the shared SDK turn helper.
- Trace Viewer separates recorded configuration and request payloads, locates failures and artifacts, groups explicit logical members and instances, links handoff evidence, and restores shareable navigation. The Messages example records member, publication, read and byte-verification evidence; older Runs keep missing evidence explicit.
- Run evidence retains each Agent's startup prompt hash, observed Pi startup configuration, and configure operation IDs and Worker ordering. Ready configuration observations require a Worker built with this change.
- SDK, Harness, CLI, RPC and Run evidence retain Host model and turn diagnostics, including known upstream status and request identity, and independent stop, protocol and delivery observations.

## v0.4.0

- AnySwarm has a new SDK package, host CLI and Worker namespace. See the [migration guide](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/en/latest.md#migrate-from-v030).

- Custom Pi models can map AnySwarm thinking levels to provider values. Startup and session configuration reject explicit unsupported levels.

- Trace Viewer counts activity across the entire Run and supports cross-page event search and timeline navigation to matching evidence.

## v0.3.0

[GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.3.0) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.3.0/SHA256SUMS)

v0.3.0 includes OpenSandbox SDK 1.2.1, the `HarnessSession` contract, per-Agent session controls, and opt-in durable recovery.

### Added

- **Unified `Harness` & `HarnessSession` contract**: Exported `createHarnessSession`, `HarnessRpcClient`, `runInput`, and the `Harness` / `HarnessContext` author contract from `@luna-shi/murm`, enabling the same Harness definition to run in-process, in the foreground CLI, and over JSONL RPC.
- **Interactive sessions & user questions**: Added `--lifetime interactive`, `--interaction questions`, and `context.askUser()` across built-in and custom Harnesses — Subagents supports multi-turn Root sessions, TaskPool routes feedback to the active fenced Execution, and PeerMesh accepts directed user batches and controlled per-member stop.
- **Per-Agent session controls & compaction guard**: Native Pi workers now expose `runtime.session` (`configure`, `compact`, `abortRetry`, `clearQueue`, `getState`, `getStats`, `getMessages`), structured context delivery (`append`, `nextTurn`, `steer`, `followUp`), and `hooks.beforeCompact` to stop an Agent before unwanted automatic compactions.
- **Opt-in durable recovery & `murm recover`**: Added persistent same-host Runtime ownership, `recoverRuntime()` with dynamic Service restoration (`restoreService`), cleanup-only `murm recover`, epoch-fenced Worker control, bounded cursor long polling, operation queues, and `runtime.probeWorkerEvent()`.
- **Custom Sandbox Providers & Kubernetes guide**: Added external `SandboxProvider` support via `createSandbox({ provider })`, plus a pinned official OpenSandbox Kubernetes deployment guide and capacity benchmark tooling.
- **Expanded executors & model protocols**: Added image-installed custom executor adapters, verified Pi version selection (`1.3.0` / `1.4.0`), streaming **Chat Completions** for Pi, custom trusted host model transports, and staged disk-backed project file transfers for larger repositories.
- **New SDK walkthrough & CLI diagnostics**: Added [Build Your First SDK Harness](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/first-harness.md), `murm --version`, structured setup timing and connection reports, and schema-derived `swarm service invoke ... --help` examples and input diagnostics.

### Changed

- **OpenSandbox SDK 1.2.1 & unified callbacks**: Local and remote OpenSandbox connections now use the official OpenSandbox SDK 1.2.1. `murm setup` persists connection settings shared by `setup`, `doctor`, and built-in Harnesses, and each Runtime serves both Service Bridge and Model Gateway through a single `connection.publicUrl`.
- **Standalone Harness modules**: Subagents, TaskPool, PeerMesh, Lead-Worker, and Substrate can now be installed and built independently in their own directories against `@luna-shi/murm`. Fixed Lead-Worker and FATE benchmark entrypoints moved under `dist/benchmarks/`.
- **Service CLI & installer improvements**: Startup prompts now advertise `swarm service invoke <service> <operation>` (TaskPool keeps its shorthand commands). The CLI installer automatically falls back to `$HOME/.local` when the global npm prefix is unwritable, and local `murm setup` builds missing Worker images from the bundled Dockerfile and prints actionable pull/mirror guidance on failure.

- The [Quickstart](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/quickstart.md) installer reports its actual package root and returns download errors. Local setup builds missing or incompatible built-in Workers and preserves failed probe evidence. Trace Viewer shows the matching project Run’s business outcome and cleanup.
- Harness operation timeouts retain the failure code and confirmed Runtime cleanup in the Run report.

### Breaking Changes

- **Removed built-in `local-docker`, exact disk quotas, and live shared host mounts**: Removed the legacy Landlock ABI 5+ / rootful `sudo` `local-docker` backend, exact byte/inode workspace quotas, and host shared workspace mounts from the built-in provider. IP/port egress allowlists now require OpenSandbox `egressMode: 'dns+nft'`.
- **Worker protocol `murm-core-v2`**: Host and Worker images must upgrade together to Worker protocol v2 (`murm-core-v2`); older Worker images fail fast with a version mismatch error.
- **Deprecated legacy connection options**: `lifecycleBaseUrl`, `isolation.network: 'api'`, and dual `{port}` callback templates are deprecated in favor of `endpoint` and `connection.publicUrl`.

---

## v0.2.0 — 2026-11-27

[GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.2.0) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.2.0/SHA256SUMS) · `ghcr.io/luna-shi/murm-worker:0.2.0`

First public open-source release of `murm` as a single unified TypeScript SDK, CLI, and Trace Viewer package.

### Added

- **Unified `@luna-shi/murm` public SDK**: Narrow root entry exporting `createRuntime`, `createSandbox`, `DEFAULT_WORKER_IMAGE`, `getExecutorCapabilities`, `ServiceRegistry`, `createInProcessAdapter`, and `createHttpJsonAdapter` with full TypeScript declarations ([SDK & API Reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/api.md)).
- **Live observation & runtime management**: `runtime.onEvent` real-time stream (`output`, `settled`, `error`, `exit`, `agentChanged`, `runtimeChanged`, `management`), live `runtime.profiles` / `runtime.services` / `runtime.access` management APIs, and `runtime.files` (`snapshot` / `replace` with SHA-256 digest CAS).
- **Dual executors & open Pi model catalog**: Supports **Pi (`1.3.0`)** (with session `forkFrom` context forking) and **Codex CLI (`0.172.0`)** behind the host Model Gateway. Pi ships a built-in `openai` Responses catalog (`gpt-5.4`, `gpt-5`, `gpt-5-mini`, `gpt-4.1`, `gpt-4.1-mini`, `o4-mini`) and accepts any custom streaming OpenAI Responses-compatible `provider` + `model` via host-synthesized, SHA-256-attested catalogs.
- **Unified host CLI (`murm`)**:
  - `murm --harness <builtin|file|pkg> --prompt <text>` (foreground and JSONL `--mode rpc`)
  - `murm setup` (transparent host preflight, local OpenSandbox `release-1.2.0` container, GHCR-first Worker image pull with local Dockerfile build fallback, and live loopback smoke probe)
  - `murm doctor [--config <config.js>] [--smoke]`
  - `murm init --template subagents --dir <directory>`
- **Built-in Trace Viewer (`murm trace`)**: Folded directly into `src/trace-viewer/` inside `@luna-shi/murm` with zero extra dependencies — swimlane timeline, collaboration handoff links, model/service/session inspectors, resumable SSE live tailing, and automatic SSH forwarding hints.
- **Five reference Harnesses**: `Subagents`, `TaskPool`, `PeerMesh`, `Substrate`, and `Lead-Worker` built on the shared Runtime ([Choose a Harness](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/index.md)).
- **Public distribution & release automation**:
  - One-line CLI installer hosted on GitHub Pages (`https://luna-shi.github.io/murm/install.sh`)
  - Versioned (`luna-shi-murm-0.2.0.tgz`), latest (`luna-shi-murm.tgz`), and `SHA256SUMS` GitHub Release assets
  - Multi-arch (`linux/amd64`, `linux/arm64`) prebuilt Worker image at `ghcr.io/luna-shi/murm-worker:0.2.0`
  - Bilingual EN/ZH Astro documentation site deployed to GitHub Pages

### Changed

- Renamed package from `@murm/core` to `@luna-shi/murm` and merged the standalone Trace Viewer package into `@luna-shi/murm` (eliminating global `murm` binary collisions).
- Built-in CLI Harnesses (`subagents`, `taskpool`, `notes`, `messages`) now default to `DEFAULT_WORKER_IMAGE` and accept unified `MURM_MODEL_*` / `MURM_WORKER_IMAGE` environment variables alongside per-Harness overrides.
- Rewrote EN/ZH [Quickstart](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/quickstart.md) and [SDK & API Reference](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/reference/api.md) guides with transparent Linux host prerequisites (Landlock ABI 5+, rootful Docker Engine, host utilities, least-privilege `sudoers`) and self-contained TypeScript SDK examples.

### Security & Isolation

- Same-host Linux Docker isolation with per-sandbox `tmpfs` byte/inode quotas, Landlock ABI 5+ filesystem policy (`agent-filesystem-policy`), and per-UID `nftables` egress rules permitting only the host Bridge and Model Gateway.
- Revocable per-Agent gateway tokens; upstream model API keys and external Service credentials stay on the trusted host.

---

## v0.1.2 — 2026-11-12

[GitHub Tag](https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.2)

- Mission-scoped flat Task flow with exclusive leases, fencing versions, Material publication, immutable Mission Workspace Git revisions, and centralized Judge checking.
- Independent Service peer hosts and durable SQLite ledgers.

---

## v0.1.0 — 2026-11-11

[GitHub Tag](https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.0)

- Initial SwarmEnv real-Agent acceptance milestone running isolated Pi Agents on OpenSandbox.
