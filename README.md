<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anyswarm-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/anyswarm-logo-light.svg" />
  <img alt="AnySwarm" src="docs/assets/anyswarm-logo-light.svg" width="108" height="90" />
</picture>

<h1>AnySwarm</h1>

<p><strong>Run multi-agent tasks and inspect the results.</strong></p>

<p>Run local Codex or Pi peers on a task, inspect existing run records, or build a custom Harness with the TypeScript SDK.</p>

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
  <a href="docs/zh/overview.md">中文文档</a>
</p>

</div>

---

## Build a Swarm Program from source

The [Program SDK](docs/en/swarm-program.md) ([中文](docs/zh/swarm-program.md)) supports autonomous agents with an optional controller. The [two-member example](examples/swarm-program/index.ts) uses one execution permit, a local transactional Medium and an offline record. Run the local checks with `npm run test:focus -- 'test/m1/*.test.ts'` after installing development dependencies. These entry points are in the development tree.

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

See the [local execution reference](docs/en/reference/cli.md#freeswarm-from-an-existing-session) ([中文](docs/zh/reference/cli.md#在当前会话里调用-freeswarm)) for backend selection, control commands and cleanup. Shared peers can overwrite each other's edits. Review instructions are advisory. Closing stops members and preserves changes, including candidate worktrees. Check the actual diff and tests before accepting a result.

## Building an isolated Harness

AnySwarm separates **how Agents collaborate (the Harness)** from **how Agents are isolated, supervised, and observed (the Runtime)**. You write a lightweight TypeScript Harness — host-governed Services, Agent Profiles & permissions, orchestration & events, and independent acceptance checks. The Runtime manages isolated OpenSandbox execution, host-gated model access, authenticated Service calls, and declared artifact collection. Stop receipts distinguish confirmed execution stop, successful export and pending cleanup.

## Current SDK capabilities

- **Authenticated Service calls** — The Bridge validates schemas and current operation grants, and supplies the authenticated caller identity. Service authors implement shared-state rules, transactions and result checks.
- **Isolated SDK execution** — Run `anyswarm setup` to prepare local OpenSandbox, or configure a trusted Sandbox Provider. The Runtime keeps its upstream model credentials on the host. The local peer CLI uses the installed executor and its local permissions.
- **Inspectable execution records** — Per-agent archives, model records, Service calls and optional state exports can be opened in the bundled browser Trace Viewer (`anyswarm trace`). Missing records and pending exports remain explicit.
- **Programmable coordination** — Existing Subagents, TaskPool, Substrate and AutoResearch applications use the public Runtime. Authors supply collaboration rules, model configuration and independent result checks.

## Quick Start

For local peers, use the [short setup above](#call-a-swarm-from-your-current-project). The options below prepare OpenSandbox for isolated Harness runs.

### Option A — Set up with your Coding Agent (Recommended)

Copy this prompt into Claude Code, Codex, or Cursor. The [Agent Setup Runbook](SETUP.md) ([中文版](SETUP.zh.md)) probes the environment and works within the system changes and model budget you authorize:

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

1. **[Current SDK concepts](docs/en/concepts.md)** — Runtime, Profiles, Agent sessions, Services and execution records.
2. **[Build your first SDK Harness](docs/en/first-harness.md)** — Write a minimal two-agent Harness in TypeScript with a host Service, read/write role permissions, and byte-verified output.
3. **Core SDK reference** — [Runtime](docs/en/runtime.md) · [Services](docs/en/services.md) · [Sandboxes](docs/en/sandbox.md) · [Agents & Profiles](docs/en/agents.md) · [Host Gateway](docs/en/gateway.md) · [Trace Viewer](docs/en/trace-viewer.md).
4. **[AutoResearch application](docs/en/autoresearch.md)** — Inspect an existing optimization application with candidate patches, peer review and a host-controlled evaluator.
5. **[How to Design a Harness](docs/en/harnesses/index.md)** — Step-by-step design recipe (Services → Profiles & permissions → Orchestration & Events → Host Verification) with three core patterns:
   - **[Subagents](docs/en/harnesses/subagents.md)** — Hierarchical delegation with a member tree and mailbox Service.
   - **[TaskPool](docs/en/harnesses/taskpool.md)** — Competitive task queue with exclusive timed leases and versioned merges.
   - **[Substrate](docs/en/harnesses/substrate.md)** — Flat peer exploration backed by an append-only SQLite citation store.

Learn one interface at a time in [SDK examples](examples/README.md). For complete applications and their infrastructure requirements, see [use cases](use-cases/README.md).

## Built-in Trace Viewer

Inspect saved or live Run timelines, Service handoffs, model exchanges, and exported artifacts in a local browser UI bundled inside `@anyswarm/core` (zero extra dependencies):

```sh
anyswarm trace --root ./runs --port 8787
```

When started inside an SSH session, `anyswarm trace` prints the matching `ssh -N -L` port-forwarding command automatically. See the [Trace Viewer guide](docs/en/trace-viewer.md).

## Releases & documentation

- **Docs**: [Overview](docs/en/overview.md) · [SDK & API Reference](docs/en/reference/api.md) · [CLI Reference](docs/en/reference/cli.md) · [Types & Source Map](docs/en/reference/types.md)
- **Releases & Changelog**: [Releases](docs/en/latest.md) · [CHANGELOG.md](CHANGELOG.md) · [GitHub Releases](https://github.com/AnySwarm/anyswarm/releases)
- **Implementation & project scope**: [Architecture Manual](docs/architecture/INDEX.md) · [Project scope](docs/PROJECT.md) · [Evaluation workflow](docs/workflows/experiment.md)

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
