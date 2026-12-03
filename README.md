<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anyswarm-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/anyswarm-logo-light.svg" />
  <img alt="AnySwarm" src="docs/assets/anyswarm-logo-light.svg" width="108" height="90" />
</picture>

<h1>AnySwarm</h1>

<p><strong>Build your own multi-agent Harness.</strong></p>

<p>Let your Coding Agent write the Harness — AnySwarm provides the minimal local-first TypeScript SDK, OpenSandbox Runtime, host-governed Services, and zero-dependency browser Trace Viewer.</p>

<p>
  <a href="https://github.com/AnySwarm/anyswarm/releases"><img alt="Releases" src="https://img.shields.io/github/v/release/AnySwarm/anyswarm?style=flat-square&color=111318" /></a>
  <a href="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/AnySwarm/anyswarm/ci.yml?branch=main&style=flat-square&label=CI" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="Node.js 22.19+" src="https://img.shields.io/badge/node.js-22.19%2B-16a34a?style=flat-square" />
</p>

<p>
  <a href="https://anyswarm.github.io/anyswarm/">Website</a> ·
  <a href="https://anyswarm.github.io/anyswarm/trace-demo/">Trace replay demo</a> ·
  <a href="docs/en/blog/100b-tokens.md">100B-Token Essay</a> ·
  <a href="docs/en/quickstart.md">Quickstart</a> ·
  <a href="docs/en/latest.md">Releases</a> ·
  <a href="docs/zh/overview.md">中文文档</a>
</p>

</div>

---

AnySwarm separates **how Agents collaborate (the Harness)** from **how Agents are isolated, supervised, and observed (the Runtime)**. You write a lightweight TypeScript Harness — roles, host-governed Services, and stopping conditions. The Runtime owns isolated OpenSandbox execution, host-gated model & credential access, authenticated Service bridging, dual-layer observability for Coding Agents and humans, artifact collection, and verified `Stop → Export → Delete` cleanup.

> Read the architecture essay: **[What Burning 100B Tokens on Agent Swarms Taught Us](docs/en/blog/100b-tokens.md)** · **[中文版文章](docs/zh/blog/100b-tokens.md)**

## Why AnySwarm

- **Host-governed Services over raw A2A** — Natural-language chatter cannot enforce atomic leases or verify tests ran. Every shared state mechanism is a typed host Service with JSON Schema validation, per-profile ACLs, and an unforgeable `caller` identity.
- **OpenSandbox isolation, host-only keys** — Run `anyswarm setup` to prepare local Docker OpenSandbox (and scale to Kubernetes / MicroVMs via `SandboxProvider`). Model API keys and external tokens stay strictly on the host Controller.
- **Observability built for Coding Agents & humans** — Partitioned per-agent archives plus replayable Service state let Coding Agents diagnose stalls without blowing context, and open directly in the zero-dependency browser Trace Viewer (`anyswarm trace`).
- **One Runtime, any coordination contract** — Swap between hierarchical Subagents, leased TaskPool, ScaleMAS-style Substrate, or leaderless AutoResearch in user-space TypeScript without changing the Runtime.

## Quickstart

No Docker handy right now? **[Open the Trace replay demo in your browser →](https://anyswarm.github.io/anyswarm/trace-demo/)**

Install the CLI with Node.js 22.19+ and npm; Node.js 24 is recommended. The
[stable website guide](https://anyswarm.github.io/anyswarm/docs/quickstart/) is
bound to the supported published package, [v0.5.2](docs/en/latest.md#v052).
This repository's `main` branch and
[Next guides](https://anyswarm.github.io/anyswarm/docs/next/quickstart/) can include
unreleased changes. Setup checks the host and looks for a local Docker engine and an installed Pi or Codex. On macOS, start [Docker Desktop or your local container engine](docs/en/quickstart.md#docker-on-macos) before setup.

```sh
# 1. Install the released CLI & SDK package
npm install -g @anyswarm/core
anyswarm --version

# 2. Prepare OpenSandbox and save its connection
anyswarm setup

# 3. Point AnySwarm at any streaming OpenAI Responses-compatible endpoint
export ANYSWARM_MODEL_URL="https://api.openai.com/v1/responses"
export ANYSWARM_MODEL_TOKEN="sk-..."
export ANYSWARM_MODEL_ID="gpt-5-mini"

# 4. Run a multi-sandbox Harness against a project directory
mkdir -p anyswarm-first-example
cd anyswarm-first-example
printf '# Hello from AnySwarm\n\nVerify this file from an isolated subagent.\n' > README.md
anyswarm --harness subagents \
  --prompt 'Delegate inspecting README.md to an isolated subagent, verify its report, and write summary.md.' \
  --output-dir ./runs

# 5. Scrub parallel timelines, Service handoffs, and exported artifacts in Trace Viewer
anyswarm trace --root ./runs --port 8787
```

For npm prefix and PATH help, see the [Quickstart](docs/en/quickstart.md#1-install-anyswarm). Update with `npm install -g @anyswarm/core@latest`.

To opt into a published preview, install `@anyswarm/core@next` explicitly and
record `anyswarm --version`. Next documentation follows `main` and may be newer
than the last preview package. For exact reproduction, use the installed
package's examples or a candidate archive with its recorded commit and SHA-256.

The installed SDK builds the local Worker using its bundled materials and the selected host executor. Set `ANYSWARM_WORKER_IMAGE` when using a custom Worker image. Use `--harness` to select any built-in (`subagents`, `autoresearch`, `taskpool`, `peermesh`, `substrate`, `lead-worker`, `notes`, `messages`), a local ESM module, or an installed package. In `--mode rpc`, tasks arrive over JSONL with live `status` and `stop` control.

## Build with the TypeScript SDK (and your Coding Agent)

Install `@anyswarm/core` in your Node.js project, or export a self-contained editable Harness with `anyswarm eject`:

```sh
npm install @anyswarm/core
```

The root package exposes **four orthogonal capability groups**:

1. **Isolated Runtime & Workspace Lifecycle** — `createRuntime`, `recoverRuntime`, `Runtime` (`spawn` / `send` / `interrupt` / `stop` / `close`), read-only workspace mounts, on-demand write grants, and verified `Stop → Export → Delete` archival.
2. **Agent-Native Services** — `ServiceRegistry`, `inProcessService`, `httpService`, `mcpService`, `managedProcessLifecycle`, and `serviceFromManifest` with schema validation, per-profile ACLs, unforgeable `ServiceCaller` identity, and replayable `ServiceLiveState`.
3. **Sandbox & Executor Providers** — `createSandbox`, `resolveSandboxConnection`, `createPiExecutor`, `createCodexExecutor`, `createExecutorAdapter`, and custom `SandboxProvider` hooks.
4. **Programmatic Runner & Coding-Agent RPC** — `runWithReport`, `runInput`, `readHarnessResult`, `createHarnessSession`, `runProjectRpc`, and `HarnessRpcClient`.

**Agent-First Onboarding:** `@anyswarm/core` ships with [`AGENTS.md`](AGENTS.md) and complete TypeScript types. Export a starter with `anyswarm eject example --dir ./my-harness` and ask Claude Code, Codex, or Cursor to edit `business.ts` / `harness.ts` for your own workflow — your Coding Agent can use the public SDK for Runtime and Service operations.

- Core building blocks & tutorials: [Sandboxes](docs/en/sandbox.md) · [Runtime](docs/en/runtime.md) · [Agents](docs/en/agents.md) · [Host Gateway](docs/en/gateway.md) · [Services](docs/en/services.md) · [First SDK Harness](docs/en/first-harness.md) · [Build a Swarm Harness](docs/en/build-your-harness.md)
- Exact signatures, CLI flags, and types: [API Reference](docs/en/reference/api.md) · [CLI Reference](docs/en/reference/cli.md) · [Types & Source Map](docs/en/reference/types.md)

## AutoResearch showcase

[AutoResearch](examples/autoresearch/README.md) runs a team of equal peers on
a finite research task. They share findings, review candidates and submit
patches to a trusted evaluator. The guide includes the pinned FrontierCS-2
demo, a custom evaluator path and the Trace records to inspect.

## Built-in Harnesses

All examples run on the exact same, unmodified `@anyswarm/core` Runtime — start with the zero-extra-infrastructure examples first:

| Tier | Example / Topology | What it demonstrates | Start here |
| --- | --- | --- | --- |
| **Start Here** | **First Harness & Subagents** | Two-Agent Service handoff (`first-harness`) and hierarchical delegation (`subagents`) using only local OpenSandbox. | [First Harness](docs/en/first-harness.md) · [Subagents](docs/en/harnesses/subagents.md) |
| **Flagship Showcase** | **AutoResearch** | Leaderless peer sandboxes writing, reviewing, and competing patches against a deterministic host Evaluator. | [AutoResearch](examples/autoresearch/README.md) |
| **Zero-Infra Topologies** | **TaskPool & Substrate** | Exclusive leased task claiming (`taskpool`) and ScaleMAS-style immutable citation graphs (`substrate`) with local SQLite state. | [TaskPool](docs/en/harnesses/taskpool.md) · [Substrate](docs/en/harnesses/substrate.md) |
| **Advanced / Infra-Heavy** | **PeerMesh, Lead-Worker, Code & Super** | Git/Gitea/Mattermost team meshes (`peermesh`, `lead-worker`) and programmatic/daemon reference prototypes (`code`, `super`, `harness-session`). | [Examples Index](examples/README.md) · [Choose a Harness](docs/en/harnesses/index.md) |

## Built-in Trace Viewer

Inspect saved or live Run timelines, Service handoffs, model exchanges, and exported artifacts in a local browser UI bundled inside `@anyswarm/core` (zero extra dependencies):

```sh
anyswarm trace --root ./runs --port 8787
```

When started inside an SSH session, `anyswarm trace` prints the matching `ssh -N -L` port-forwarding command automatically. See the [Trace Viewer guide](docs/operations/trace-viewer.md).

## Releases & documentation

- **Releases**: [Current release](docs/en/latest.md) · [发行版本 (中文)](docs/zh/latest.md) · [GitHub Releases](https://github.com/AnySwarm/anyswarm/releases)
- **Changelog**: [CHANGELOG.md](CHANGELOG.md) · [Website Changelog](docs/en/changelog.md) · [更新日志 (中文)](docs/zh/changelog.md)
- **Architecture & research**: [Architecture Manual](docs/architecture/INDEX.md) · [Research Context](docs/PROJECT.md) · [ProgramBench Pastel](benchmarks/programbench-pastel/README.md) · [PutnamBench TaskPool](benchmarks/putnambench-taskpool/README.md)

## Contributing & developing from source

```sh
git clone https://github.com/AnySwarm/anyswarm.git
cd anyswarm
npm ci --ignore-scripts
npm run typecheck
npm run test:focus -- test/core-thinking-levels.test.ts
```

These deterministic checks do not need a model account or running Sandbox.
Ordinary PRs merge into `main` without a version bump or npm publication; a
release PR prepares the stable version. See [CONTRIBUTING.md](CONTRIBUTING.md), [Development Workflow](docs/workflows/development.md), and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
