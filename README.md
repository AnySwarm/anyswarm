<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anyswarm-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/anyswarm-logo-light.svg" />
  <img alt="AnySwarm" src="docs/assets/anyswarm-logo-light.svg" width="108" height="90" />
</picture>

<h1>AnySwarm</h1>

<p><strong>Build your own multi-agent Harness.</strong></p>

<p>Build teams of isolated Agents that share findings, use host Services, and leave inspectable results. Define the workflow in TypeScript or adapt it with your Coding Agent.</p>

<p>
  <a href="https://github.com/AnySwarm/anyswarm/releases">GitHub Releases</a>
  <a href="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="Node.js 22.19+" src="https://img.shields.io/badge/node.js-22.19%2B-16a34a?style=flat-square" />
</p>

<p>
  <a href="https://anyswarm.github.io/anyswarm/trace-demo/index.html?run=p-limit-handoff">Replay a Real Run (No Install)</a> ·
  <a href="https://anyswarm.github.io/anyswarm/">Website</a> ·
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
- **OpenSandbox isolation, host-only keys** — Run `anyswarm setup` to prepare local Docker OpenSandbox (and scale to Kubernetes / MicroVMs via `SandboxProvider`). Model API keys stay on the host Controller; each integration explicitly controls any credentials granted to an Agent.
- **Observability built for Coding Agents & humans** — Partitioned per-agent archives plus replayable Service state let Coding Agents diagnose stalls without blowing context, and open directly in the zero-dependency browser Trace Viewer (`anyswarm trace`).
- **One Runtime, any coordination contract** — Swap between hierarchical Subagents, leased TaskPool, ScaleMAS-style Substrate, or leaderless AutoResearch in user-space TypeScript without changing the Runtime.

## Real tasks, inspectable results

**Repository handoff.** Give `subagents` a real project directory. Root delegates entry points and run instructions to one child, modules and tests to another, then combines their file-backed findings into `report.md`. Inspect the member messages, source reads and exported report in the same Run. The browser replay below shows this workflow on the p-limit repository.

**AutoResearch.** Equal peers develop and review patches in separate Sandboxes. A host-controlled evaluator receives frozen candidates and records training and final results. The current [AutoResearch guide](docs/en/autoresearch.md) explains the FrontierCS-2 setup, candidate identities and evaluation boundary. The [recorded AutoResearch runs](https://github.com/AnySwarm/anyswarm/pull/359) preserve the real model, review, training and final evaluation evidence.

## Quick start: hand off a real repository

[Open the p-limit replay](https://anyswarm.github.io/anyswarm/trace-demo/index.html?run=p-limit-handoff) and choose **Files & Results** to read the original `report.md`.

Use Node.js 22.19+ with npm. The commands below use the Subagents export from [a package built from this checkout](docs/en/quickstart.md#build-and-install-from-source-main). Stable 0.5.2 predates this source export. For that version, follow the [stable guide](https://anyswarm.github.io/anyswarm/docs/quickstart/) on Node.js 24 LTS.

Start your local Docker engine and install a supported Pi or Codex backend. Use a streaming, tool-capable model you have access to. Setup checks infrastructure. Your model is exercised by the handoff itself.

```sh
anyswarm setup

export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
git -C ./handoff-input checkout --detach a8a6fbec4e0e866d6d779b10889bb4f5567e70eb
anyswarm eject subagents --dir ./handoff
(
  cd ./handoff
  npm install
  npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
    --prompt 'Prepare an engineering handoff for this repository. Assign two different children: ask one to find its public entry points, exported types and how to run the repository checks, and ask the other to identify scheduling flow, core state and test coverage. Have both return independent concrete findings to Root with file paths and line numbers. Wait for both; cross-check their citations. Write a useful report.md with the architecture, verified commands, risks and open questions. Only create report.md; do not modify source, install dependencies or claim to have run checks you only read about.' \
    --output-dir ../runs
)
anyswarm trace --root ./runs --port 8787
```

The [independent VM runs](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753) used these time budgets with GPT-6.1 Sol. The exported configuration allows 360 seconds of work, 70 seconds per model request and 60 seconds for cleanup. It requires `report.md` as the sole collected file. Change the model settings to match your provider. To investigate your own project, replace `../handoff-input` with its path. Agents receive private copies. Look for the archived report in the printed artifact paths under `./runs`.

Check that the two delegated checks actually occurred, that `report.md` cites the captured files, and that export and cleanup completed. Generic Subagents records `acceptance: not-run`: Agent completion and exported bytes do not prove the report's conclusions. Repository size, model behavior and environment affect runtime. The [Quickstart](docs/en/quickstart.md) covers setup, timeouts and inspection.

To opt into a published preview, install `@anyswarm/core@next` explicitly and
record `anyswarm --version`. Next documentation follows `main` and may be newer
than the last preview package. For exact reproduction, use the installed
package's examples or a candidate archive with its recorded commit and SHA-256.

## Build with the SDK or your Coding Agent

Use the SDK tutorials in order: [First Harness](docs/en/first-harness.md) teaches a two-Agent Service handoff and exact exported-byte checks; [Parallel Swarm](docs/en/build-your-harness.md) adds three researchers, peer review and synthesis. Both use the same public Harness interface and one Runtime for the team.

**Source candidate required for the revised tutorials.** The new `first-harness` and `parallel-swarm` eject targets and their author guides are not part of stable `0.5.2`. Use the [source package instructions](docs/en/quickstart.md#build-and-install-from-source-main) from the matching revision before following these commands. Keep the candidate commit and archive hash with your result. Stable installation remains appropriate for the Subagents Quickstart above.

```sh
anyswarm eject parallel-swarm --dir ./my-harness
cd ./my-harness
npm install
```

### Copy Prompt for Claude Code / Codex / Cursor

The exported `AGENTS.md` is written for authors of their own Harness. The repository's [AGENTS.md](AGENTS.md) governs maintenance of AnySwarm itself.

```text
Help me adapt AnySwarm to my workflow. First confirm that the installed source candidate supports `anyswarm eject parallel-swarm --dir ./my-harness`; do not assume stable 0.5.2 has this target. Export it if ./my-harness does not already exist. Read ./my-harness/AGENTS.md and README.md, then the installed @anyswarm/core types. Ask me for the business objective, input directory, and acceptance criteria if they are missing. Modify the exported Harness using public SDK APIs, one Runtime for the team, private Agent workspaces, and host Services for shared state. Keep report export, evidence checks, timeouts, and cleanup explicit. Run the available local checks, then explain how to run it and what those checks do and do not verify. Do not overwrite my source project or start a paid model run without my approval.
```

## Three paths through the examples

All live examples need the common Runtime setup and model access. “No extra services” means their host creates the business Services locally; it does not remove Docker/OpenSandbox or model requirements.

| Tier | Purpose | Entry points and requirements |
| --- | --- | --- |
| **1 · Start and learn** | One useful CLI task, then two SDK lessons | [Subagents repository handoff](docs/en/quickstart.md); [First Harness](docs/en/first-harness.md) → [Parallel Swarm](docs/en/build-your-harness.md). |
| **2 · Applications and topology references** | Understand an application, or adapt a collaboration policy | [AutoResearch](docs/en/autoresearch.md), with its current FrontierCS-2 requirements; [Subagents](docs/en/harnesses/subagents.md), [TaskPool](docs/en/harnesses/taskpool.md) and [Substrate](docs/en/harnesses/substrate.md), with local business Services. |
| **3 · Advanced source and integrations** | Study routing, protocols, or external collaboration systems | `super`, `code`, `harness-session`, and focused Service examples. [PeerMesh](docs/en/harnesses/peermesh.md) needs Gitea, Mattermost, MySQL and its Board process; [Lead-Worker](docs/en/harnesses/lead-worker.md) needs Gitea. Code development is paused. |

See the [complete example index](examples/README.md) for implementation ownership, input/output contracts and status, or [choose a Harness](docs/en/harnesses/index.md) by collaboration mechanism.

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
