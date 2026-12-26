# AnySwarm documentation

Start with the user guides to set up AnySwarm, learn the SDK, or design your own multi-agent Harness.

## Start using AnySwarm

Use [SDK examples](../examples/README.md) for a sequence of focused lessons. Use [complete applications](../use-cases/README.md) to study a full controller, its dependencies and its acceptance checks.

| Goal | English | 中文 |
| --- | --- | --- |
| Build an autonomous Swarm Program | [Program SDK](en/swarm-program.md) | [自主协作程序](zh/swarm-program.md) |
| Run local agents on a task | [Local sessions](en/reference/cli.md#freeswarm-from-an-existing-session) | [本地会话](zh/reference/cli.md#在当前会话里调用-freeswarm) |
| Set up with a Coding Agent (Claude Code / Codex) | [SETUP.md](../SETUP.md) | [SETUP.zh.md](../SETUP.zh.md) |
| Understand what AnySwarm provides | [Overview](en/overview.md) | [文档总览](zh/overview.md) |
| Install, run a first task, and open Trace Viewer | [Quickstart](en/quickstart.md) | [快速上手](zh/quickstart.md) |
| Build a 2-minute mental model | [Core Concepts](en/concepts.md) | [核心概念](zh/concepts.md) |
| Write your first two-agent SDK Harness | [Build your first SDK Harness](en/first-harness.md) | [搭建第一个 SDK Harness](zh/first-harness.md) |
| Read the current SDK guides | [Runtime](en/runtime.md) · [Services](en/services.md) · [Sandboxes](en/sandbox.md) · [Agents](en/agents.md) · [Gateway](en/gateway.md) · [Trace Viewer](en/trace-viewer.md) | [Runtime](zh/runtime.md) · [Services](zh/services.md) · [Sandbox](zh/sandbox.md) · [Agent](zh/agents.md) · [Gateway](zh/gateway.md) · [观测与调试](zh/trace-viewer.md) |
| Inspect an optimization application | [AutoResearch](en/autoresearch.md) | [AutoResearch](zh/autoresearch.md) |
| Design your own Harness & compare core patterns | [How to Design a Harness](en/harnesses/index.md) ([Subagents](en/harnesses/subagents.md) · [TaskPool](en/harnesses/taskpool.md) · [Substrate](en/harnesses/substrate.md)) | [如何设计 Harness](zh/harnesses/index.md)（[Subagents](zh/harnesses/subagents.md) · [TaskPool](zh/harnesses/taskpool.md) · [Substrate](zh/harnesses/substrate.md)） |
| Look up SDK exports, CLI flags & types | [API](en/reference/api.md) · [CLI](en/reference/cli.md) · [Types](en/reference/types.md) | [API](zh/reference/api.md) · [CLI](zh/reference/cli.md) · [类型](zh/reference/types.md) |
| Track releases & changelog | [Releases](en/latest.md) · [Changelog](en/changelog.md) | [最新版本](zh/latest.md) · [更新日志](zh/changelog.md) |

## Understand or change the implementation

[Architecture](architecture/INDEX.md) is the current implementation manual. It explains the SDK, backend, Harnesses, domain Services, and compatibility paths, including errors, storage, prompts, and cleanup. Start with the [system overview](architecture/00-overview.md), then follow the chapter for the behavior you need. [GLOSSARY.md](../GLOSSARY.md) keeps general SDK terms separate from TaskPool-specific terms.

| Reference | Purpose |
| --- | --- |
| [Development](workflows/development.md) | Build, validate, and contribute changes. |
| [Release CLI acceptance](workflows/release-cli-acceptance.md) | Verify the installed CLI, one-shot Runs, Trace, eject, and npm upgrades. |
| [Release updates and documentation versions](workflows/release-and-docs-versioning.md) | Verify candidates, publish releases, and advance stable guides. |
| [Coding Agent instructions](../AGENTS.md) | Project-specific work rules, permissions, and documentation requirements. |
| [AutoResearch implementation](architecture/28-autoresearch.md) | Internal design details for AutoResearch and FrontierCS-2 evaluation. |
| [Trace Viewer operations](operations/trace-viewer.md) | Inspect saved and active Run records. |
| [Website implementation](architecture/22-website.md) | Content loading, links, bilingual build, and deployment. |
| [Project scope](PROJECT.md) · [Experiment workflow](workflows/experiment.md) | Open-source goals and requirements for optional evaluation runs. |
| [Third-party notices](third-party-notices.md) | Attribution and licenses. |
