<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/anyswarm-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/anyswarm-logo-light.svg" />
  <img alt="AnySwarm" src="docs/assets/anyswarm-logo-light.svg" width="108" height="90" />
</picture>

<h1>AnySwarm</h1>

<p><strong>Build your own multi-agent Harness.</strong></p>

<p>A local-first TypeScript SDK and CLI for running isolated Agents, connecting them to shared Services, and observing checkable multi-agent Runs.</p>

<p>
  <a href="https://github.com/AnySwarm/anyswarm/releases"><img alt="Releases" src="https://img.shields.io/github/v/release/AnySwarm/anyswarm?style=flat-square&color=111318" /></a>
  <a href="https://github.com/AnySwarm/anyswarm/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/AnySwarm/anyswarm/ci.yml?branch=main&style=flat-square&label=CI" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="Node.js 22.19+" src="https://img.shields.io/badge/node.js-22.19%2B-16a34a?style=flat-square" />
</p>

<p>
  <a href="https://anyswarm.github.io/anyswarm/">Website</a> ·
  <a href="docs/en/quickstart.md">Quickstart</a> ·
  <a href="docs/en/latest.md">Releases</a> ·
  <a href="docs/en/changelog.md">Changelog</a> ·
  <a href="docs/en/build-your-harness.md">Build a Swarm Harness</a> ·
  <a href="docs/zh/overview.md">中文文档</a>
</p>

</div>

---

AnySwarm separates **how Agents collaborate** from **how Agents are isolated and supervised**. You write the **Harness** — who starts work, what shared state and Services Agents can call, and what evidence establishes completion. The **Runtime** owns isolated OpenSandbox execution with a configured executor, host-gated model access, authenticated Service bridging, live observation, artifact collection, and verified cleanup.

## Why AnySwarm

- **One Runtime, any topology** — Swap between recursive Subagents, leased TaskPool, PeerMesh, Substrate, or Lead-Worker without modifying the Runtime.
- **Sandbox Provider interface** — Run `anyswarm setup --mode local`, or save an existing OpenSandbox endpoint and one Runtime callback with `anyswarm setup --mode existing`. Supply a custom Provider through the root SDK when you need a different Sandbox integration. Model API keys and external Service tokens stay on the trusted Controller.
- **Configurable executors, models and file budgets** — Use an installed Pi or Codex, optionally pin its exact version, or select an image-installed adapter. Use Responses with Pi or Codex, Chat Completions with Pi, or a trusted Host transport. Configure import, live file operations and export separately.
- **Single unified package** — `@anyswarm/core` bundles the TypeScript SDK, `anyswarm` CLI, `swarm` container CLI, built-in Harnesses, and the zero-dependency browser Trace Viewer (`anyswarm trace`).

## Quick start

Install the current stable CLI with Node.js 22.19+ and npm on Linux or macOS. Local OpenSandbox is separate: the current release requires a Linux Controller, Docker Engine and a supported npm-installed Pi or Codex. For native macOS local setup ([#339](https://github.com/AnySwarm/anyswarm/issues/339)), [install and start Docker Desktop for Mac](docs/en/quickstart.md#docker-on-macos) or start your existing local Linux container engine. The npm command does not install the engine.

```sh
# 1. Install the released CLI
npm install -g @anyswarm/core
anyswarm --version

# 2. Prepare OpenSandbox and save its connection
anyswarm setup --backend pi

# 3. Point AnySwarm at any streaming OpenAI Responses-compatible endpoint
export ANYSWARM_MODEL_URL="https://api.openai.com/v1/responses"
export ANYSWARM_MODEL_TOKEN="sk-..."
export ANYSWARM_MODEL_ID="gpt-5-mini"

# 4. Run a built-in Harness against your project
mkdir -p anyswarm-first-example
cd anyswarm-first-example
printf '# Hello from AnySwarm\n' > README.md
anyswarm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs

# 5. Inspect timelines, model exchanges, and artifacts in the built-in Trace Viewer
anyswarm trace --root ./runs --port 8787
```

The [shell installer](docs/en/quickstart.md#1-install-anyswarm) also installs the CLI and enables `anyswarm update`. For an npm global install, update with `npm install -g @anyswarm/core@latest`.

The installed SDK builds the local Worker using its bundled materials and the selected host executor. Set `ANYSWARM_WORKER_IMAGE` when using a custom Worker image. Use `--harness` to select any built-in (`subagents`, `taskpool`, `peermesh`, `substrate`, `lead-worker`, `notes`, `messages`), a local ESM module, or an installed package. In `--mode rpc`, tasks arrive over JSONL with live `status` and `stop` control.

## Build with the TypeScript SDK

Install the TypeScript SDK in your Node.js project.

```sh
npm install @anyswarm/core
```

[v0.5.0](docs/en/latest.md#v050) is the first supported release of `@anyswarm/core`. Import Runtime, Service and Sandbox Provider APIs from this package. The [SDK reference](docs/en/reference/api.md#install-the-sdk) also covers verified source archives. The [First Harness tutorial](docs/en/first-harness.md) copies examples from the installed SDK.

- Core building blocks & Swarm tutorial: [Sandboxes](docs/en/sandbox.md) · [Runtime](docs/en/runtime.md) · [Agents](docs/en/agents.md) · [Host Gateway](docs/en/gateway.md) · [Services](docs/en/services.md) · [Build a Swarm Harness](docs/en/build-your-harness.md)
- Minimal runnable two-Agent script: [`examples/messages/handoff.ts`](examples/messages/handoff.ts)
- Exact signatures, CLI flags, and types: [API Reference](docs/en/reference/api.md) · [CLI Reference](docs/en/reference/cli.md) · [Types & Source Map](docs/en/reference/types.md)

## Built-in Harnesses

The repository includes five substantial Harnesses sharing the same Runtime with different collaboration policies:

| Harness | How Agents coordinate | Start here |
| --- | --- | --- |
| **Subagents** | A parent creates and directs children through a scoped Service; Pi can fork conversation context. | [Guide](docs/en/harnesses/subagents.md) · [Example](examples/subagents/README.md) |
| **TaskPool** | Agents exclusively claim leased Tasks and publish Materials and Workspace revisions toward a shared Mission. | [Guide](docs/en/harnesses/taskpool.md) · [Example](examples/taskpool/README.md) |
| **PeerMesh** | Peers coordinate with Git, Mattermost messages, and a shared Board, each with its own identity and branch. | [Guide](docs/en/harnesses/peermesh.md) · [Example](examples/peermesh/README.md) |
| **Substrate** | A fixed peer pool publishes, searches, reads, and cites immutable contributions (with optional Lean/FATE checking). | [Guide](docs/en/harnesses/substrate.md) · [Example](examples/substrate/README.md) |
| **Lead-Worker** | A lead and fixed or dynamic helpers coordinate through a Board and retain deliveries in Git. | [Guide](docs/en/harnesses/lead-worker.md) · [Example](examples/lead-worker/README.md) |

Use the [first SDK Harness](docs/en/first-harness.md) to write one two-Agent
definition for `createHarnessSession`, explicit foreground and RPC. The Run
handle manages input, questions, observations and completion.

See [example dependencies and ownership](examples/README.md) and [common deployment](deploy/README.md) for the services each mechanism needs.

Compare mechanisms in [Choose a Harness](docs/en/harnesses/index.md) or write your own in [Build Your Own Harness](docs/en/build-your-harness.md).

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
npm run build
npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [Development Workflow](docs/workflows/development.md), and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
