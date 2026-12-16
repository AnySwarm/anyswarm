<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anyswarm-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/anyswarm-logo-light.svg" />
  <img alt="AnySwarm" src="docs/assets/anyswarm-logo-light.svg" width="108" height="90" />
</picture>

<h1>AnySwarm</h1>

<p><strong>Give your coding agent a swarm.</strong></p>

<p>Call peers from your current session, keep working and change direction as you learn. Start with FreeSwarm or build a custom Harness with the TypeScript SDK.</p>

<p>
  <a href="https://github.com/AnySwarm/anyswarm/releases">GitHub Releases</a>
  <a href="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="Node.js 22.19+" src="https://img.shields.io/badge/node.js-22.19%2B-16a34a?style=flat-square" />
</p>

<p>
  <a href="https://anyswarm.github.io/anyswarm/trace-demo/">Trace Demos (No Install)</a> ·
  <a href="https://anyswarm.github.io/anyswarm/">Website</a> ·
  <a href="SETUP.md">Agent Setup Runbook</a> ·
  <a href="docs/en/quickstart.md">Quickstart</a> ·
  <a href="docs/en/blog/100b-tokens.md">100B-Token Essay</a> ·
  <a href="docs/zh/overview.md">中文文档</a>
</p>

</div>

---

## Call a swarm from your current project

Install the CLI on Linux or macOS with Node.js 22.19+ and a configured Codex or Pi. Local peers work in your checkout and consume model quota. No Docker setup is needed for this path.

```sh
npm install -g @anyswarm/core@latest
anyswarm start --agents 2 --time 15m "Reproduce the parser failure. Preserve my edits."
anyswarm list
```

Use the returned run ID in place of `RUN`. Add `--backend pi` to the start command to use Pi instead of the default Codex.

```sh
anyswarm send RUN "Keep the public API unchanged."
anyswarm spawn RUN --workspace worktree "Try an alternative fix with the same tests."
anyswarm inspect RUN --member a3
anyswarm close RUN
```

**Prefer to stay in chat?** [Connect your coding agent](docs/en/reference/cli.md#freeswarm-from-an-existing-session) · [中文安装和使用](docs/zh/reference/cli.md#在当前会话里调用-freeswarm)

> Ask two peers to review my diff for ten minutes. Have one check API compatibility and the other check failure recovery. Leave my files alone.

The Codex, Claude Code and Pi skills can choose **free**, **repair**, **compare** or **review**. DSH uses native sessions. An Orca coordinator can start managed workers and an optional panel shows workspace activity. Shared peers can overwrite each other's edits. Review instructions are advisory. Closing stops members and preserves changes, including candidate worktrees.

## Building an isolated Harness

AnySwarm separates **how Agents collaborate (the Harness)** from **how Agents are isolated, supervised, and observed (the Runtime)**. You write a lightweight TypeScript Harness — host-governed Services, Agent Profiles & permissions, orchestration & events, and independent acceptance checks. The Runtime owns isolated OpenSandbox execution, host-gated model & credential access, authenticated Service bridging, partitioned archives, and verified `Stop → Export → Delete` cleanup.

> Read the architecture essay: **[What Burning 100B Tokens on Agent Swarms Taught Us](docs/en/blog/100b-tokens.md)** · **[中文版文章](docs/zh/blog/100b-tokens.md)**

## Why AnySwarm

- **Host-governed Services over raw A2A** — Natural-language chatter cannot enforce atomic leases or verify tests ran. Every shared state mechanism is a typed host Service with JSON Schema validation, per-profile ACLs, and an unforgeable `caller` identity.
- **OpenSandbox isolation, host-only keys** — Run `anyswarm setup` to prepare local Docker OpenSandbox (and scale to Kubernetes / MicroVMs via `SandboxProvider`). Model API keys stay on the host Controller and are never injected into containers.
- **Observability built for Coding Agents & humans** — Partitioned per-agent archives plus replayable Service state let Coding Agents diagnose stalls without blowing context, and open directly in the zero-dependency browser Trace Viewer (`anyswarm trace`).
- **One Runtime, any coordination contract** — Swap between hierarchical Subagents, leased TaskPool, open-ended Substrate, or leaderless AutoResearch in plain TypeScript without changing the Runtime.

## Quick Start

For local FreeSwarm, use the [short setup above](#call-a-swarm-from-your-current-project). The options below prepare OpenSandbox for isolated Harness runs.

### Option A — Set up with your Coding Agent (Recommended)

Copy this prompt into Claude Code, Codex, or Cursor. It uses the dedicated [Agent Setup Runbook](SETUP.md) ([中文版](SETUP.zh.md)), which probes your environment first and asks your approval before installing system tools (like Docker Desktop or Node) or running any paid model demo:

```text
Read https://anyswarm.github.io/anyswarm/setup.md and guide me through setting up @anyswarm/core@latest on this machine.
```

### Option B — Manual CLI Setup

Requires Node.js `>= 22.19`, Git, a running Docker engine (Docker Desktop / OrbStack on macOS, Docker Engine on Linux), and Pi or Codex installed on the host.

```sh
npm install -g @anyswarm/core@latest
npm install -g @earendil-works/pi-coding-agent   # or: npm install -g @openai/codex
anyswarm setup
anyswarm doctor --smoke
```

Run a real multi-agent repository handoff and inspect it in the browser:

```sh
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
anyswarm eject subagents --dir ./handoff
(
  cd ./handoff
  npm install
  npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
    --prompt 'Prepare an engineering handoff for this repository: split entry points/checks and core scheduling/tests across two subagents, cross-check citations, and write report.md.' \
    --output-dir ../runs
)
anyswarm trace --root ./runs --port 8787
```

See [Quickstart](docs/en/quickstart.md) for full prerequisites, remote SSH port forwarding, and optional local AutoResearch testing.

<span id="three-paths-through-the-examples"></span>

## Learn & Design Your Own Harness

1. **[Core Concepts](docs/en/concepts.md)** — 2-minute tour of the six building blocks.
2. **[Build your first SDK Harness](docs/en/first-harness.md)** — Write a minimal two-agent Harness in TypeScript with a host Service, read/write role permissions, and byte-verified output.
3. **Core SDK & Plugins** — [Runtime](docs/en/runtime.md) · [Services](docs/en/services.md) · [Sandboxes](docs/en/sandbox.md) · [Agents & Profiles](docs/en/agents.md) · [Host Gateway](docs/en/gateway.md) · [Trace Viewer](docs/en/trace-viewer.md).
4. **[Flagship Walkthrough: AutoResearch](docs/en/autoresearch.md)** — See all six SDK building blocks combined in an autonomous multi-peer research loop with a host-controlled Evaluator ([live 1-hour replay](https://anyswarm.github.io/anyswarm/trace-demo/index.html?run=autoresearch-full)).
5. **[How to Design a Harness](docs/en/harnesses/index.md)** — Step-by-step design recipe (Services → Profiles & permissions → Orchestration & Events → Host Verification) with three core patterns:
   - **[Subagents](docs/en/harnesses/subagents.md)** — Hierarchical delegation with a member tree and mailbox Service.
   - **[TaskPool](docs/en/harnesses/taskpool.md)** — Competitive task queue with exclusive timed leases and versioned merges.
   - **[Substrate](docs/en/harnesses/substrate.md)** — Flat peer exploration backed by an append-only SQLite citation store.

See the [complete example catalog](examples/README.md) for all repository examples (including external-infrastructure integrations such as `peermesh` and `lead-worker`).

## Built-in Trace Viewer

Inspect saved or live Run timelines, Service handoffs, model exchanges, and exported artifacts in a local browser UI bundled inside `@anyswarm/core` (zero extra dependencies):

```sh
anyswarm trace --root ./runs --port 8787
```

When started inside an SSH session, `anyswarm trace` prints the matching `ssh -N -L` port-forwarding command automatically. See the [Trace Viewer guide](docs/en/trace-viewer.md).

## Releases & documentation

- **Docs**: [Overview](docs/en/overview.md) · [SDK & API Reference](docs/en/reference/api.md) · [CLI Reference](docs/en/reference/cli.md) · [Types & Source Map](docs/en/reference/types.md)
- **Releases & Changelog**: [Releases](docs/en/latest.md) · [CHANGELOG.md](CHANGELOG.md) · [GitHub Releases](https://github.com/AnySwarm/anyswarm/releases)
- **Architecture & research**: [Architecture Manual](docs/architecture/INDEX.md) · [Research Context](docs/PROJECT.md) · [ProgramBench Pastel](benchmarks/programbench-pastel/README.md) · [PutnamBench TaskPool](benchmarks/putnambench-taskpool/README.md)

## Contributing & developing from source

```sh
git clone https://github.com/AnySwarm/anyswarm.git
cd anyswarm
npm ci --ignore-scripts
npm run typecheck
npm run test:focus -- test/core-thinking-levels.test.ts
```

These deterministic checks do not need a model account or running Sandbox. See [CONTRIBUTING.md](CONTRIBUTING.md), [Development Workflow](docs/workflows/development.md), and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
