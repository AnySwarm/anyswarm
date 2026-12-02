---
title: Releases and main updates
description: Install the current CLI and SDK, migrate from v0.4.0, and find archived releases.
section: RELEASES
order: 15
---

## v0.5.0

AnySwarm v0.5.0 updates the Service API and publishes the TypeScript SDK as [@anyswarm/core on npm](https://www.npmjs.com/package/@anyswarm/core/v/0.5.0). The managed CLI is available from the [GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.5.0). See the [changelog](changelog.md#v050) for the full set of changes.

```bash
npm install @anyswarm/core
```

To migrate an existing SDK project, switch imports to `@anyswarm/core`, update the [Service and Profile calls](services.md#migrate-existing-sdk-code), then run `npm uninstall @anyswarm/anyswarm` and commit the updated lockfile. The [First SDK Harness](first-harness.md) uses example sources from the installed SDK.

For the first managed CLI upgrade from v0.4.1, rerun the official installer with your existing installation prefix. For example, if you installed under `$HOME/.local`:

```sh
curl -fsSL https://anyswarm.github.io/anyswarm/install.sh | npm_config_prefix="$HOME/.local" sh
anyswarm --version
```

After the switch, subsequent managed CLI upgrades use `anyswarm update`.

## v0.4.1

AnySwarm v0.4.1 added managed CLI updates, local Worker builds from supported Pi or Codex installations, and richer Run diagnostics.

| Distribution | Links |
| --- | --- |
| CLI | [GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.4.1) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.4.1/SHA256SUMS) · [Quickstart](https://github.com/AnySwarm/anyswarm/blob/v0.4.1/docs/en/quickstart.md) |
| TypeScript SDK | [SDK archive](https://github.com/AnySwarm/anyswarm/releases/download/v0.4.1/luna-shi-anyswarm-0.4.1.tgz) · [First SDK Harness](https://github.com/AnySwarm/anyswarm/blob/v0.4.1/docs/en/first-harness.md) |
| Changes | [Changelog](changelog.md#v041) |

To reproduce a v0.4.1 project, download the SDK archive and `SHA256SUMS` from the links above into the same directory. In that directory, run `sha256sum -c --ignore-missing SHA256SUMS` and check that the versioned archive reports `OK`. Install it from the project directory.

```bash
export ANYSWARM_SDK_ARCHIVE=/absolute/path/to/luna-shi-anyswarm-0.4.1.tgz
npm install --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
```

Keep `ANYSWARM_SDK_ARCHIVE` set while following the linked v0.4.1 First SDK Harness tutorial. The archive uses the original import path `@anyswarm/anyswarm`. To move an existing project to the current SDK, follow the [v0.5.0 migration](#v050).

## Upgrade from v0.4.0 to the managed installer

To migrate a v0.4.0 CLI, run the [official installer](quickstart.md#1-install-anyswarm) once. If npm installed your current CLI in a custom writable prefix, set `npm_config_prefix` for the installer to use that directory. The installer reports the active CLI path. Later CLI upgrades use `anyswarm update`.

The managed release ignores saved v0.4.0 OpenSandbox connection files. Bring forward any custom endpoint explicitly during setup. To prepare a managed service on the previous port, with Pi selected for example, run:

```sh
anyswarm setup --mode local --endpoint http://127.0.0.1:18080 --backend pi
```

Replace the sample address with your own. If the old container still owns that port and the new CLI cannot verify ownership, finish its Runs with the old version and retire the container before preparing a managed service there. To keep an already-running service, use [existing-service mode](quickstart.md#connect-to-an-existing-opensandbox) with its endpoint and credentials. Pass your old callback URL with `--public-url` if you set a custom one.

## Features available in v0.4.0

### 1. OpenSandbox SDK 1.2.1, unified callbacks, and Kubernetes support

- **Official SDK integration**: Both local and remote connections now run through OpenSandbox SDK 1.2.1. `anyswarm setup` persists your endpoint, credentials, and callback URL in owner-only user config shared across `setup`, `doctor`, and built-in Harnesses.
- **Single callback URL (`connection.publicUrl`)**: Each Runtime serves both Service Bridge (`/bridge`) and Model Gateway (`/model/<alias>`) from one callback origin, preserving reverse-proxy path prefixes and replacing the old dual-URL `{port}` templates.
- **Custom providers & Kubernetes guide**: Plug in any external sandbox backend via `createSandbox({ provider })`, use the pinned [OpenSandbox Kubernetes deployment guide](../../deploy/opensandbox-kubernetes/README.md), and enable packet-level allowlists with `egressMode: 'dns+nft'`.

### 2. Unified `Harness` contract & `HarnessSession`

- **Write once, run three ways**: The root `@luna-shi/anyswarm` entry exports the standard `Harness` and `HarnessContext` contract. The same module runs in-process via `createHarnessSession()`, in the foreground CLI (`anyswarm --harness`), and over JSONL RPC via `HarnessRpcClient`.
- **Interactive turns & user questions**: Keep runs interactive with `--lifetime interactive`, request terminal or client input with `--interaction questions` and `context.askUser()`, and inspect or control individual Agents while a run is active.
- **Standalone examples & new walkthrough**: The five collaboration examples can each be installed and built outside the repository against a matching SDK archive. Follow [Build Your First SDK Harness](first-harness.md) for a step-by-step two-Agent handoff tutorial.

### 3. Per-Agent session controls & compaction hooks

- **`runtime.session` API**: Native Pi workers now expose `configure`, `compact`, `abortRetry`, `clearQueue`, `getState`, `getStats`, and `getMessages` for each Agent.
- **Structured context injection**: Send structured context payloads via `runtime.send()` with explicit `delivery` timing (`'append'`, `'nextTurn'`, `'steer'`, or `'followUp'`).
- **Compaction guard (`hooks.beforeCompact`)**: Register a host policy in `createRuntime()` to cap automatic compactions and cleanly stop, archive, and export an Agent before an unwanted compaction cycle (see [Agent session settings and context](agents.md#6-session-controls-and-structured-context)).

### 4. Opt-in durable recovery & `anyswarm recover`

- **Recover interrupted runs**: Enable `persistence` in `createRuntime()` to store durable allocation ownership on the host, then resume an interrupted run on the same Linux host (within the same OS boot) via `recoverRuntime()` and reattach dynamic Services through `restoreService`.
- **Cleanup-only recovery CLI**: Run `anyswarm recover --run-dir <dir> --config <module>` to reclaim cleanup authority, run `close()`, and confirm full archival and sandbox deletion (exits `0` only when cleanup is complete).
- **Cursor-based event streaming & probes**: Workers stream events over bounded cursor long polling, and `runtime.probeWorkerEvent()` measures end-to-end authenticated event latency without calling a model (see [Durable recovery and Kubernetes](runtime.md#6-durable-recovery-and-kubernetes)).

### 5. Expanded executors, model protocols, and large-directory transfers

- **Pluggable executors & Chat Completions**: Select verified Pi versions or image-installed custom executor adapters; Pi now supports streaming **Chat Completions** alongside Responses, and the host accepts custom trusted model transports.
- **Local Worker setup**. `anyswarm setup` reuses a compatible local Worker or builds a missing or incompatible built-in Worker from the installed package. The [Quickstart](quickstart.md) includes the verified README run and Trace Viewer steps.
- **Disk-backed transfers & smoother CLI UX**: Separate import, live-sync, and export file budgets with disk-backed chunked transfers handle larger project folders. The installer now falls back to `$HOME/.local` automatically, `anyswarm --version` reports the installed build, and `swarm service invoke ... --help` prints required fields and derived examples.

## Install or upgrade

To pin the historical v0.4.0 release, verify its archive in a fresh download directory and install it for the current user.

```bash
mkdir -p anyswarm-v0.4.0 && cd anyswarm-v0.4.0
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/luna-shi-anyswarm-0.4.0.tgz
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
npm install -g --prefix "$HOME/.local" --ignore-scripts "./luna-shi-anyswarm-0.4.0.tgz"
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

Expect version `0.4.0`. Continue with the [v0.4.0 Quickstart](https://github.com/AnySwarm/anyswarm/blob/v0.4.0/docs/en/quickstart.md).

## Migrate from v0.3.0

1. Finish or recover active Runs with the original Controller and Worker. Confirm Sandbox deletion or record retained ownership before replacing either component. Use `anyswarm trace --root <old-runs-dir>` to read saved Run reports from the previous root.
2. Remove the old global package from the npm prefix that installed it before installing AnySwarm in the same prefix. npm rejects the install while the previous package owns the shared `swarm` binary. For the user prefix:

   ```sh
   npm uninstall --global --prefix "$HOME/.local" @luna-shi/murm
   ```

   Install `@luna-shi/anyswarm`, replace the old dependency and SDK imports in each project, update the npm lockfile, and use `anyswarm` in host scripts. The guest command remains `swarm`.
3. Replace the `MURM_` environment prefix with `ANYSWARM_`. Rerun `anyswarm setup` to populate private configuration under `~/.config/anyswarm/`. If an old local service still occupies port 8080, retire it after confirming its Sandboxes are gone, or select a free port using `ANYSWARM_LIFECYCLE_URL`.
4. For v0.4.0 use `ghcr.io/luna-shi/anyswarm-worker:0.4.0` or its matching executor-specific tag. Rebuild custom Worker images and executor adapters with the matching AnySwarm protocol. Update custom transports and proxy header allowlists to the matching `x-anyswarm-*` headers. Upgrade separately deployed TaskPool Service hosts with the Controller. The renamed Catalog description changes its manifest hash, so a mixed-version Catalog fails the readiness check. See the [Worker protocol](../architecture/16-pi-opensandbox-backend.md) and [Bridge](../architecture/04-services.md) chapters.

The [v0.3.0 release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.3.0) still contains its original package and checksums. Use the [versioned v0.3.0 guide](https://github.com/AnySwarm/anyswarm/blob/v0.3.0/docs/en/quickstart.md) for that release.

## Migrating from v0.2.0 to v0.3.0

> Need to maintain an existing `v0.2.0` host? See the [v0.2.0 release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.2.0) and the [v0.2.0 host setup guide](https://github.com/AnySwarm/anyswarm/blob/v0.2.0/docs/en/quickstart.md).

- **Removed built-in `local-docker` and shared host mounts**: The legacy Landlock ABI 5+ / rootful `sudo` `local-docker` backend, exact byte/inode tmpfs quotas, and live shared workspace mounts have been removed from the built-in provider. Use `runtime.files` or shared Services for file handoffs, and OpenSandbox `dns+nft` for IP/port egress allowlists.
- **Worker protocol upgraded to `murm-core-v2`**: Upgrade the host CLI/SDK and Worker image together (run `murm setup` to refresh local images); older worker images fail fast on handshake with a protocol mismatch error.
- **Connection config migration**: Prefer `endpoint` over the deprecated `lifecycleBaseUrl` alias in `createSandbox()`, and migrate dual Bridge/Gateway callback URLs to a single `connection.publicUrl` (see [Sandbox migration table](sandbox.md#4-resources-and-migration-from-v020)).
- **Service CLI syntax & benchmark entrypoints**: Startup prompts now advertise `swarm service invoke <service> <operation>` (TaskPool retains its shorthand commands). Fixed Lead-Worker and FATE benchmark runners moved under `dist/benchmarks/`.

See the **[Changelog](changelog.md)** for full release history, or try the interactive **[Trace Viewer](trace-viewer.md)**.

## Install v0.2.0

Install the pinned v0.2.0 archive with npm. Its CLI predates `murm --version`, so use npm to verify what installed.

```bash
prefix="$HOME/.local"
npm install -g --prefix "$prefix" --ignore-scripts --allow-remote=root \
  https://github.com/AnySwarm/anyswarm/releases/download/v0.2.0/luna-shi-murm-0.2.0.tgz
export PATH="$prefix/bin:$PATH"
MURM_ROOT="$(npm root -g --prefix "$prefix")/@luna-shi/murm"
printf '%s\n' "$MURM_ROOT"
npm ls -g --prefix "$prefix" @luna-shi/murm --depth=0
```

Use the printed package root to locate the package assets for manual deployment. If you used the website installer, use the root it printed for your actual prefix. An administrator must install any helper invoked through sudo in a root-controlled location, including its parent directories.

A clean Debian 13.8 installation reproduced Agent startup failure after both sudo checks in the v0.2.0 guide passed. This release still requires an administrator-managed strict-local host setup. For a first local Run, use the [Quickstart](quickstart.md), which uses OpenSandbox APIs for Agent startup and cleanup.

For a project SDK dependency, use the same pinned archive URL without `-g` and `--prefix`. npm 12+ requires `--allow-remote=root` when a lockfile contains the GitHub Release tarball URL.

## Host requirements

The released v0.2.0 OpenSandbox isolation backend requires a single Linux host (`x86_64` or `aarch64`) with **Linux kernel Landlock ABI >= 5**, **Node.js 22.19+**, local **rootful Docker Engine**, host utilities (`python3`, `nftables`, `util-linux`, `coreutils`, `iproute2`), and least-privilege non-interactive `sudo` rules. See the [v0.2.0 Quickstart](https://github.com/AnySwarm/anyswarm/blob/v0.2.0/docs/en/quickstart.md) for this release’s installation instructions.
