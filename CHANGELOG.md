# Changelog

All notable changes to **AnySwarm** (`@anyswarm/core`) are documented in this file.
For the current install commands, see [Releases](docs/en/latest.md) ([中文版](docs/zh/latest.md)).

## [Unreleased]

- Let trusted local Pi sessions select a provider from an explicit Pi account directory. Require a declared model and endpoint, resolve authentication in Pi, and omit provider error details from new session records.

- Remove the optional Linux Codex project boundary from the 0.8.0 candidate. Stop scoped Runs before upgrading. `ANYSWARM_CODEX_PROJECT` is ignored and local shell reads can extend beyond the project. Explicit Gateway selection and default ChatGPT sign-in are unchanged.

## [0.8.0]

**Breaking upgrade from npm 0.7.0.** Drain old Runs with the original binary and use separate storage. See the [compatibility matrix](docs/en/latest.md) or [中文迁移指南](docs/zh/latest.md).

- Hold executor callback and status-poll terminal states while an explicit interrupt is awaiting stop evidence. Confirmed stops remain cancelled, unconfirmed stops preserve settled or failed outcomes when known while keeping the operator receipt pending, and late callbacks cannot affect a successor activation.

- Preserve explicit interruption classification when an executor reports failure while handling the abort. A confirmed stop remains a cancelled activation, while failures that occur before an interruption request stay visible as failures.

- Serialize only the bounded SQLite schema/WAL initialization retry when concurrent clients first open a fresh swarm control root. A transient `database is locked` during journal setup no longer turns an identical `start` into a generic `UNAVAILABLE`, while non-lock errors and a five-second contention limit still fail closed.

- Preserve every accepted `close` request identity across owner startup races. Each request receives its own terminal receipt, same-key CLI/MCP retries return the matching result, and changed arguments conflict without relabelling unresolved resources as released.

- Add explicit trusted local Codex Gateway auth mode. ChatGPT login remains the default, Gateway selection requires a configured provider name and matching native configuration, and authentication failures do not fall back between modes. Sandbox, project and sensitive-account boundaries remain unchanged.

- Add the offline AutoResearch migration example with Program, Medium and Record receipts, an independent verifier, and bilingual usage guidance. The example preserves historical boundaries, leaves C52's final unknown, and does not run models or checkers.

- Enable built-in controlled Codex on macOS through live CLI and MCP with the signed OpenAI standalone client. Content checks compare the entire text. Default to read-only project text tools, require explicit permission for writes and block takeover without writer exit evidence. The CLI also accepts a separately authenticated loopback Responses endpoint. Shell commands and custom launchers remain unavailable. Enforce the 64 KiB limit on raw UTF-8 text, replay historical launch receipts after takeover and distinguish missing local sign-in from denied account access. Allow a new request after the Owner records a managed preparation failure before Run startup, including a timeout with an initialized empty registry. Stop forwarding when the project helper exits unexpectedly.

- Reject live `start` and `create` on unsupported hosts before issuing a launch receipt. Existing offline views and pending command receipts remain accessible.

- Bind live verification to the committed Git tree and observed edits. A changed tree or incomplete inventory blocks a passing handoff until it can be checked again.

- Restore the live Codex journey with a background owner, retryable CLI/MCP and bundled plugin. Share one current or managed project, reconnect, revise goals and fence writers before replacement. Add explicit local ChatGPT sign-in with bounded workspace permissions, evidence-driven continuation and truthful unreachable/pending cleanup. Scripted, installed-plugin and real-environment acceptance remain separately recorded in #426.

- Opt into one live managed project across isolated same-host Linux Docker members. The relay checks the mounted directory and non-root access before the first command. Recover verified container exits, failed setup before create and overlapping releases of the last shared bridge. Keep silent remote executions connected during long commands. See the [four-peer example](examples/swarm-program/workspace/README.md).

- Prepare a persistent managed project or select a trusted local directory by name. Members share live files, keep private homes and release compute independently. Retry interrupted lease and writer cleanup, fence managed directories opened through borrowed selectors and keep native RPC temporary files private. Shared DSH, FreeHand and Codex sessions mask known local paths in explicit Responses requests, including tool replies and resumed history. Shared Pi sessions redact known project and home prefixes in provider inputs, including paths from shell tool results.

- Share confirmed admission outcomes between simultaneous identical inputs, preserve external status proofs across late original replies, and consume the exact Agensh prompt notices when their old tool lease has expired.

- Enforce Run and turn budgets even when local tools delay Node timers. Fence uncertain reservations, close pending ticks and watchers, and validate status replies within the active reconciliation pass. A later independent MCP call can reopen a failed connection.
- Preserve Legion recovery eligibility after refusal, deliver a pending Teams task and its mail once per version, and prevent a private Agensh message from appearing in both the prompt and a tool reply.

- Add `planSwarm`, `startSwarm`, `defineMedium` and `definePolicy` for bounded authoring on the existing Host. All seven reference Programs use these declarations. Policies can handle ticks, explicit changes, conditional inputs and recipient-bound delivery. Inspect deployment readiness, input receipts, operations and per-resource cleanup.
- Connect selected external tools through `mcp` with an operator-installed MCP client. Reconcile uncertain writes by operation ID when the service supports status lookup.

- Preserve terminal activation receipts when abort handlers finish synchronously. Keep Agensh history private to the intended turn, reject stale notice confirmations and defer inbox acknowledgement until recipient activity. Preserve Legion wake identities through ordinary delivery and definite refusal.

- Expose executor acceptance separately from dispatch attempts. Track exact activations across watch gaps with `activationStatus` and `waitForAny`. Stage managed in-memory views with `managedState` and retry confirmed transient write rollbacks under the original request.
- Preserve unread Teams mail across refusal, reconcile cancelled turns and harden the seven reference Programs. Expanded local controls check native input, Git handover, citation coverage, transaction rollback and cleanup.

- Preserve deterministic ZIP-compatible file timestamps in frozen ProgramBench submissions. The reference Agensh message adapter rejects retired recipients before dispatch and preserves prior receipts.

- Add [reference Programs and offline comparisons](benchmarks/fidelity/README.md) for seven collaboration patterns, native deployment regressions and independent evidence checks. The [architecture guide](docs/architecture/37-reference-fidelity.md) describes the observable guarantees and the limits of each comparison.

- Run seven [collaboration examples](docs/en/expressiveness.md) and a single-member baseline through the public SDK. [中文指南](docs/zh/expressiveness.md) covers the same examples. A separate [experiment runner](benchmarks/expressiveness/README.md) records native calls, checks artifacts and verifies resource cleanup.
- Isolate ProgramBench test collection from submitted self-tests. The evaluator overlaps Pandoc retry delays under the same CPU quota and verifies the effective Docker launches during receipt rechecks.
- Add `@anyswarm/core/sessions` for scoped in-turn tools, delegated child operations and native Codex, Pi, DSH and FreeHand sessions. Choose local worktrees, Docker or OpenSandbox independently of Program policy. Native clients and sandbox services are optional deployment dependencies.

- Reject incomplete offline records during verification. Cancel queued delegated spawns with their parent turn, share writer stop capacity across interruptions and stops, and use fresh Executor identities for new interruption attempts.
- Reject oversized HTTP requests before recording remote uncertainty, collect paginated Codex reviews, and generate the SDK reference from the public TypeScript declarations.

- Run trusted Program activations in supervised Linux processes with persistent directory leases, guarded cleanup and an optional read-only Codex adapter.
- Recover versioned autonomous Programs on the same machine. Preserve consumed prefixes and budgets, fence old writers and reconcile uncertain external writes by identity.
- Share model admission across Runs with bounded queues, fair scheduling, reservations and explicit uncertain outcomes.
- Skip subscription position queries for unrelated topics and media when a managed write commits. Periodic reconciliation remains active.
- Compare application coordination and Program policies with reproducible fault, load and recovery evidence.
- Build autonomous Swarm Programs through the new Build, Run, Analysis and adapter entry points. The single-host scheduler handles bounded execution, versioned grants, change-driven wakeups and shutdown. Local managed media provide transactional receipts. On-disk review preserves terminal decisions and tracks unresolved allocations. Offline checks flag missing causal links and contradictory release reports. See the [guide](docs/en/swarm-program.md) and [中文指南](docs/zh/swarm-program.md).

- **Breaking** — remove the previous Runtime, native session manager, Harness and Service APIs, deployment scripts, old application commands and their package dependencies. Older Run directories require the matching old release. See [migration](docs/architecture/31-program-cutover.md).
- Run, recover, inspect and verify Programs from one CLI and release archive. Interrupt a specific live turn or retire one authorized member from a Handle.
- Share preparation and cleanup capacity across a Host's Runs, index notifications by complete source identity and rebuild the index on recovery.
- Add opt-in read-only Codex threads, an external HTTP Medium adapter and bounded file publication for private directory leases.

## [0.7.0]

- Keep cleanup ownership after failed starts, cancel pending sandbox preparation, and surface unavailable controllers, interrupted turns and Orca session replacements.

- Choose free exploration, joint repair, independent candidates or split review in Codex, Claude Code and Pi. Support DSH 0.2.2-rc.5 and 0.3.0-rc.2. Package the Pi extension separately and inspect workspace agents in an optional Orca panel. Pi preserves multiple reply blocks, and Orca can recover worker reports from matching task records.

- Start and steer a local FreeSwarm from the CLI, Codex plugin or Pi extension. Add members in the current checkout or a separate Git worktree, monitor usage and keep candidates after closing. Codex peers honor local `read-only`, `workspace-write` and `danger-full-access` settings. Includes an Orca worker adapter, a DSH profile bundle and opt-in OpenSandbox snapshots.

- AutoResearch exports a two-machine OpenSandbox example and supports up to 32 peers. Custom Sandbox Providers can reuse the authenticated transport through `createOpenSandboxManager()`.

## [0.6.1]

- Trace Viewer adds a Canvas 2D multi-scale timeline density view, semantic deduplication with Raw track toggles, and a universal Services Sankey tab visualizing recorded Service calls and Agent capabilities.
- Allow up to 30 minutes for a local Worker Docker build and report the Docker build deadline explicitly when setup times out.
- Restructure bilingual documentation around a Coding Agent setup runbook (`SETUP.md` / `SETUP.zh.md`), an earlier First Harness guide, an end-to-end AutoResearch SDK walkthrough, and a four-step Harness Design Guide.

## [0.6.0]

- Run ejected TypeScript Harnesses and configuration files on Node 26, including TypeScript enums. Core CI runs the installed source example on Node 22.19, 24 and 26.
- Align doctor and built-in Subagents model protocol settings. Managed Linux setup reports unsupported older rootless Docker engines before pulling or building images.
- Link the README directly to the real p-limit replay and document the pinned input, runtime limits and expected report for reproducing the repository handoff.

- Replay a recorded p-limit Subagents handoff on the website with three Agent lanes, selected Service events and the original report. The Trace Viewer keeps inspector controls reachable on narrow screens.
- Trace Viewer retains the recorded file version on open, preserves UTF-8 and Copy across pages, and labels limited static previews. Static export filters supported credential fields in structured previews.

- AutoResearch ships an editable two-peer FrontierCS-2 case with backend and model setup checks, shared budgets, official final evidence and candidate hash verification in Trace Viewer.
- Source Harness RPC resolves missing JavaScript file URLs to their TypeScript author files and keeps recognized startup errors visible to clients. Existing compiled JavaScript retains precedence.
- One-shot terminals show the final business string or JSON result once, with safe multiline rendering and a bounded preview; piped JSON and saved reports retain their existing contract.
- Trace defaults to the standard Harness state directory, waits for a missing root, discovers saved Harness reports without Runtime traces, and refreshes the Run list automatically. A uniquely matching Runtime replaces the list row while existing report links and complete recorded results remain readable.
- `createSandbox()` snapshots connection settings without enumerating host interfaces. Runtime creation applies explicit callback options and that snapshot before automatic discovery. Setup and doctor honor supported callback addresses and report unavailable network inspection separately from configuration import failures.
- Present the real-repository handoff and AutoResearch use cases on the homepage. The Next guides add a repository Quickstart, editable download sets and a copyable Harness authoring prompt.
- Add complete editable exports for Subagents, First Harness and Parallel Swarm. First Harness defaults to a preset channel, and Parallel Swarm verifies per-researcher contributions, reviews, snapshot citations and report delivery.
- Verify and retain the same candidate archive across CI installation checks. Release verification runs the frozen CLI/export tests, and npm publication verifies the downloaded package and fresh SDK/CLI installations.
- Add manually triggered npm `next` previews with unique versions. Preview packaging leaves the checkout's formal version and npm `latest` unchanged.
- Separate release-pinned stable documentation from unreleased `next` guides, including bilingual navigation, search, source links and example downloads.
- Clarify development, contribution and release responsibilities in `AGENTS.md`, the contributor guide, templates and maintenance instructions.
- Added a bilingual homepage, standalone Blog and Changelog, and a browser Trace replay entry.

## [0.5.2]

- The host CLI opens with Quickstart. Replace terminal aliases with `anyswarm --harness <name> --prompt <text>` for one-shot work or `--mode rpc` for multiple turns. One-shot Runs show milestones and a Trace command on a terminal. Code and Personal are available as editable SDK examples.
- Install the CLI with npm. The homepage and Quickstart offer one command. npm owns upgrades and removal, and `anyswarm update` displays the command for the active prefix.
- Setup and doctor default to local OpenSandbox, detect the installed backend and Docker, and reuse saved local settings. Checking a remote service requires explicit existing mode.
- The package registers only `anyswarm` on the host. Use `anyswarm` in place of `anys`. Worker images supply their internal `swarm` command. For an old script-managed install, clear its owned links before reinstalling with npm. [Upgrade instructions](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/quickstart.md#update-the-cli)

## [0.5.1]

- AutoResearch runs four equal Kimi K3 peers on the official FrontierCS-2 demo and shows their research, candidates and train feedback in the terminal stream and in live Trace. The same Harness supports custom trusted evaluators and source export.
- AutoResearch provides a Linux FrontierCS-2 demo with four research peers, official train and final evaluation, and live Trace. The default Kimi K3 route requires its own configuration and end-to-end acceptance is tracked in [#337](https://github.com/AnySwarm/anyswarm/issues/337).
- Personal receives GitHub requests in a detached Router-led Harness. The streaming terminal shows decisions and supports per-work Draft PR approval.
- Native macOS setup with Docker Desktop uses the selected Pi or Codex installation and supports exact version pins.
- On Linux, run `anys -u code` in a local project to edit with one Agent, delegate in chat when needed, and inspect patches and verification in the shared terminal. Export its TypeScript source with `anys eject code`.
- The installed `anys` alias opens the same streaming composer as `anyswarm`, with generic Harness selection, inline decisions and per-member controls. `anys run` loads TypeScript sources, and `anys eject example` exports an editable Harness bound to its SDK candidate.
- Install the CLI from the homepage with global npm or the shell installer. The public package locks runtime dependencies separately from the development tools used in the checkout.

## [0.5.0]

- The SDK is available on npm as [`@anyswarm/core@0.5.0`](https://www.npmjs.com/package/@anyswarm/core/v/0.5.0). Update the project dependency and imports together. The first managed CLI upgrade across the package rename uses the official installer with the existing prefix.
- Service registration accepts named operation definitions and in-process, mapped HTTP, MCP or external CLI adapters. Pi Agents select direct, code or CLI tools. Move Profile `prompt` to `addedSystemPrompt` and `session.tools` to `tools`. Runtime manages single Service instances, and Trace Viewer shows exported Service state.

## [0.4.1]

- The [GitHub release archive](https://github.com/AnySwarm/anyswarm/releases/tag/v0.4.1) contains the v0.4.1 SDK under its original name, `@anyswarm/anyswarm`. Existing v0.4.0 CLI installations can migrate once through the official installer.

- Add atomic `anyswarm update` for managed CLI installations. Global npm users can switch once with the official installer. SDK projects select their own dependencies.
- Linux setup and the SDK prepare immutable local Worker images from the selected installed Pi or Codex and the SDK's own packaged build inputs. Setup reuses or restarts its managed OpenSandbox service.
- Remove `anyswarm init`. Running `anyswarm` without arguments displays help. The first and parallel Harness tutorials use the public `runInput` helper.
- Trace Viewer separates recorded configuration and request payloads, locates failures and artifacts, groups explicit logical members and instances, links handoff evidence, and restores shareable navigation. The Messages example records member, publication, read and byte-verification evidence; older Runs keep missing evidence explicit.
- Run evidence retains each Agent's startup prompt hash, observed Pi startup configuration, and configure operation IDs and Worker ordering. Ready configuration observations require a Worker built with this change.
- SDK, Harness, CLI, RPC and Run evidence retain Host model and turn diagnostics, including known upstream status and request identity, and independent stop, protocol and delivery observations.

## [0.4.0]

- Rename the project to AnySwarm. The SDK package is `@luna-shi/anyswarm`, the host CLI is `anyswarm`, and the Worker and Controller must upgrade together. See the [migration guide](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/en/latest.md#migrate-from-v030).

- Custom Pi model configurations can map AnySwarm thinking levels to provider values. Explicit unsupported levels fail at startup or during configuration.

- Trace Viewer counts activity across the entire Run and supports cross-page event search and timeline navigation to matching evidence.

## [0.3.0]

v0.3.0 includes OpenSandbox SDK 1.2.1, the `HarnessSession` contract, per-Agent session controls, and opt-in durable recovery.

### Added
- **Unified `Harness` & `HarnessSession` contract**: Exported `createHarnessSession`, `HarnessRpcClient`, `runInput`, and the `Harness` / `HarnessContext` author contract from `@luna-shi/murm`, enabling the same Harness definition to run in-process, in the foreground CLI, and over JSONL RPC.
- **Interactive sessions & user questions**: Added `--lifetime interactive`, `--interaction questions`, and `context.askUser()` across built-in and custom Harnesses — Subagents supports multi-turn Root sessions, TaskPool routes feedback to the active fenced Execution, and PeerMesh accepts directed user batches and controlled per-member stop.
- **Per-Agent session controls & compaction guard**: Native Pi workers now expose `runtime.session` (`configure`, `compact`, `abortRetry`, `clearQueue`, `getState`, `getStats`, `getMessages`), structured context delivery (`append`, `nextTurn`, `steer`, `followUp`), and `hooks.beforeCompact` to stop an Agent before unwanted automatic compactions.
- **Opt-in durable recovery & `murm recover`**: Added persistent same-host Runtime ownership, `recoverRuntime()` with dynamic Service restoration (`restoreService`), cleanup-only `murm recover`, epoch-fenced Worker control, bounded cursor long polling, operation queues, and `runtime.probeWorkerEvent()`.
- **Custom Sandbox Providers & Kubernetes guide**: Added external `SandboxProvider` support via `createSandbox({ provider })`, plus a pinned official OpenSandbox Kubernetes deployment guide and capacity benchmark tooling.
- **Expanded executors & model protocols**: Added image-installed custom executor adapters, verified Pi version selection (`1.3.0` / `1.4.0`), streaming **Chat Completions** for Pi, custom trusted host model transports, and staged disk-backed project file transfers for larger repositories.
- **New SDK walkthrough & CLI diagnostics**: Added [Build Your First SDK Harness](docs/en/first-harness.md), `murm --version`, structured setup timing and connection reports, and schema-derived `swarm service invoke ... --help` examples and input diagnostics.

### Changed
- **OpenSandbox SDK 1.2.1 & unified callbacks**: Local and remote OpenSandbox connections now use the official OpenSandbox SDK 1.2.1. `murm setup` persists connection settings shared by `setup`, `doctor`, and built-in Harnesses, and each Runtime serves both Service Bridge and Model Gateway through a single `connection.publicUrl`.
- **Standalone Harness modules**: Subagents, TaskPool, PeerMesh, Lead-Worker, and Substrate can now be installed and built independently in their own directories against `@luna-shi/murm`. Fixed Lead-Worker and FATE benchmark entrypoints moved under `dist/benchmarks/`.
- **Service CLI & installer improvements**: Startup prompts now advertise `swarm service invoke <service> <operation>` (TaskPool keeps its shorthand commands). The CLI installer automatically falls back to `$HOME/.local` when the global npm prefix is unwritable, and local `murm setup` builds missing Worker images from the bundled Dockerfile and prints actionable pull/mirror guidance on failure.
- The CLI installer retains download failures, identifies the effective package root and accepts a staged archive via `--archive`. Local setup builds missing or incompatible built-in Workers from the installed package and retains private startup diagnostics after a failed probe. Trace Viewer shows the matching Quickstart Run’s business result and uses the user's existing SSH destination for forwarding guidance.
- Harness operation timeouts retain the failure code and confirmed Runtime cleanup in the Run report.

### Breaking Changes
- **Removed built-in `local-docker`, exact disk quotas, and live shared host mounts**: Removed the legacy Landlock ABI 5+ / rootful `sudo` `local-docker` backend, exact byte/inode workspace quotas, and host shared workspace mounts from the built-in provider. IP/port egress allowlists now require OpenSandbox `egressMode: 'dns+nft'`.
- **Worker protocol `murm-core-v2`**: Host and Worker images must upgrade together to Worker protocol v2 (`murm-core-v2`); older Worker images fail fast with a version mismatch error.
- **Deprecated legacy connection options**: `lifecycleBaseUrl`, `isolation.network: 'api'`, and dual `{port}` callback templates are deprecated in favor of `endpoint` and `connection.publicUrl`.

## [0.2.0] - 2026-11-27

First public open-source release of `murm` as a single unified TypeScript SDK, CLI, and Trace Viewer package.

### Added
- **Unified `@luna-shi/murm` public SDK**: Narrow root entry exporting `createRuntime`, `createSandbox`, `DEFAULT_WORKER_IMAGE`, `getExecutorCapabilities`, `ServiceRegistry`, `createInProcessAdapter`, and `createHttpJsonAdapter` with full TypeScript declarations.
- **Live observation & runtime management**: `runtime.onEvent` real-time stream (`output`, `settled`, `error`, `exit`, `agentChanged`, `runtimeChanged`), live `runtime.profiles` / `runtime.services` / `runtime.access` management APIs, and `runtime.files` (`snapshot` / `replace` with SHA-256 digest CAS).
- **Dual executors & open Pi model catalog**: Supports **Pi (`1.3.0`)** (with session `forkFrom` context forking) and **Codex CLI (`0.172.0`)** behind the host Model Gateway. Pi now ships a built-in `openai` Responses catalog (`gpt-5.4`, `gpt-5`, `gpt-5-mini`, `gpt-4.1`, `gpt-4.1-mini`, `o4-mini`) and accepts any custom streaming OpenAI Responses-compatible `provider` + `model` via host-synthesized, SHA-256-attested catalogs.
- **Unified host CLI (`murm`)**:
  - `murm --harness <builtin|file|pkg> --prompt <text>` (foreground and JSONL `--mode rpc`)
  - `murm setup` (transparent host preflight, local OpenSandbox `release-1.2.0` container, GHCR-first Worker image pull with local Dockerfile build fallback, and live loopback smoke probe)
  - `murm doctor [--config <config.js>] [--smoke]`
  - `murm init --template subagents --dir <directory>`
- **Built-in Trace Viewer (`murm trace`)**: Folded directly into `src/trace-viewer/` inside `@luna-shi/murm` with zero extra dependencies — swimlane timeline, collaboration handoff links, model/service/session inspectors, resumable SSE live tailing, and automatic SSH forwarding hints.
- **Five reference Harnesses**: `Subagents`, `TaskPool`, `PeerMesh`, `Substrate`, and `Lead-Worker` built on the shared Runtime.
- **Public distribution & release automation**:
  - One-line CLI installer hosted on GitHub Pages (`https://luna-shi.github.io/murm/install.sh`)
  - Versioned (`luna-shi-murm-0.2.0.tgz`), latest (`luna-shi-murm.tgz`), and `SHA256SUMS` GitHub Release assets
  - Multi-arch (`linux/amd64`, `linux/arm64`) prebuilt Worker image at `ghcr.io/luna-shi/murm-worker:0.2.0`
  - Bilingual EN/ZH Astro documentation site deployed to GitHub Pages

### Changed
- Renamed package from `@murm/core` to `@luna-shi/murm` and merged the standalone Trace Viewer package into `@luna-shi/murm` (eliminating global `murm` binary collisions).
- Built-in CLI Harnesses (`subagents`, `taskpool`, `notes`, `messages`) now default to `DEFAULT_WORKER_IMAGE` and accept unified `MURM_MODEL_*` / `MURM_WORKER_IMAGE` environment variables alongside per-Harness overrides.
- Rewrote EN/ZH Quickstart and SDK docs with transparent Linux host prerequisites (Landlock ABI 5+, rootful Docker Engine, host utilities, least-privilege `sudoers`) and self-contained TypeScript SDK examples.

### Security & Isolation
- Same-host Linux Docker isolation with per-sandbox `tmpfs` byte/inode quotas, Landlock ABI 5+ filesystem policy (`agent-filesystem-policy`), and per-UID `nftables` egress rules permitting only the host Bridge and Model Gateway.
- Revocable per-Agent gateway tokens; upstream model API keys and external Service credentials stay on the trusted host.

## [0.1.2] - 2026-11-12

- Mission-scoped flat Task flow with exclusive leases, fencing versions, Material publication, immutable Mission Workspace Git revisions, and centralized Judge checking.
- Independent Service peer hosts and durable SQLite ledgers.

## [0.1.0] - 2026-11-11

- Initial SwarmEnv real-Agent acceptance milestone running isolated Pi Agents on OpenSandbox.

[0.2.0]: https://github.com/AnySwarm/anyswarm/releases/tag/v0.2.0
[0.1.2]: https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.2
[0.1.0]: https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.0

[0.3.0]: https://github.com/AnySwarm/anyswarm/releases/tag/v0.3.0
