# AnySwarm documentation

Start with the user guides to run a Harness or build your own. The English and Chinese Markdown files in this checkout describe its development revision. Website builds publish them in the explicitly unreleased `next` documentation. The default website guides use the released package and compatible documentation revisions recorded in [the documentation release manifest](../website/docs-release.json). Merging a guide change does not advance the stable documentation or publish an npm package.

## Start using AnySwarm

| Goal | English | 中文 |
| --- | --- | --- |
| Understand what AnySwarm provides | [Overview](en/overview.md) | [文档总览](zh/overview.md) |
| Inspect a real repository and export its handoff | [Quickstart](en/quickstart.md) | [快速上手](zh/quickstart.md) |
| Build a 2-minute mental model | [Core Concepts](en/concepts.md) | [核心概念](zh/concepts.md) |
| Master the 6 core building blocks | [Sandboxes](en/sandbox.md) · [Runtime](en/runtime.md) · [Agents](en/agents.md) · [Gateway](en/gateway.md) · [Services](en/services.md) · [Trace Viewer](en/trace-viewer.md) | [Sandbox](zh/sandbox.md) · [Runtime](zh/runtime.md) · [Agent](zh/agents.md) · [Gateway](zh/gateway.md) · [Services](zh/services.md) · [观测与调试](zh/trace-viewer.md) |
| Learn the two-Agent SDK handoff (source candidate) | [First SDK Harness](en/first-harness.md) | [搭建第一个 SDK Harness](zh/first-harness.md) |
| Add parallel research, peer review and synthesis | [Build a Swarm Harness](en/build-your-harness.md) | [实战：构建 Swarm Harness](zh/build-your-harness.md) |
| Choose an application, topology or advanced example | [Choose a Harness](en/harnesses/index.md) | [选择 Harness](zh/harnesses/index.md) |
| Understand AutoResearch and its current requirements | [AutoResearch](en/autoresearch.md) | [AutoResearch](zh/autoresearch.md) |
| Look up SDK exports, CLI flags & types | [API](en/reference/api.md) · [CLI](en/reference/cli.md) · [Types](en/reference/types.md) | [API](zh/reference/api.md) · [CLI](zh/reference/cli.md) · [类型](zh/reference/types.md) |
| Track the latest release & changelog | [Releases](en/latest.md) · [Changelog](en/changelog.md) | [最新版本](zh/latest.md) · [更新日志](zh/changelog.md) |

## Understand or change the implementation

[Architecture](architecture/INDEX.md) is the current implementation manual. It explains the SDK, backend, Harnesses, domain Services and retained compatibility paths, including errors, storage, prompts and cleanup. Start with the [system overview](architecture/00-overview.md), then follow the chapter for the behavior you need. [GLOSSARY.md](../GLOSSARY.md) keeps general SDK terms separate from TaskPool-specific terms.

| Reference | Purpose |
| --- | --- |
| [Development](workflows/development.md) | Build, validate and contribute changes. |
| [Release CLI acceptance](workflows/release-cli-acceptance.md) | Verify the installed CLI, one-shot Runs, Trace, eject and npm upgrades. |
| [Release updates and documentation versions](workflows/release-and-docs-versioning.md) | Verify candidates, publish npm `next` or a formal release, and advance the stable guides. |
| [Coding Agent instructions](../AGENTS.md) | Project-specific work rules, permissions and documentation requirements. |
| [Engineering record conventions](../AGENTS.md#engineering-record-conventions) | Issue scope, evidence and triage conventions. |
| [AutoResearch](architecture/28-autoresearch.md) | Prepare the FrontierCS-2 demo, watch peer research and inspect official evaluation records. |
| [Trace Viewer](operations/trace-viewer.md) | Inspect saved and active Run records. |
| [Website implementation](architecture/22-website.md) | Content loading, links, bilingual build and deployment. |
| [Research context](PROJECT.md) · [Experiment workflow](workflows/experiment.md) | Research questions, resources and evidence standards. |
| [Third-party notices](third-party-notices.md) | Attribution and licenses. |

## Current behavior and planned changes

The user guides describe the public surface of the source revision they accompany; the default website guides remain bound to the released version. The architecture manual describes how the current tree implements its behavior. Source code and generated references establish exact fields and defaults; tests and experiments establish what was verified. Changes to this baseline need corresponding documentation in their implementation PR.

The [Core / Harness design](designs/core-harness/README.md) retains reviewed, version-bound decisions and acceptance criteria. Read it with the applicable Issue and later explicit owner decisions; older first-release limits do not override those changes. The design index links the [dynamic Lead-Worker contract](designs/dynamic-lead-worker.md) and CLI scope in [#351](https://github.com/AnySwarm/anyswarm/issues/351). Current implementation belongs in Architecture; remaining acceptance stays in the original Issue/PR. Design updates, code, migration, tests and documentation are reviewed together in the implementation PR.

The examples are organized into three tiers: a real repository CLI task and SDK teaching path; AutoResearch and local collaboration references; advanced source and heavy integrations. Their Harnesses and Services live under `examples/`. TaskPool also owns its domain stores and compatibility hosts. The [example index](../examples/README.md) explains how to install and build them with the published SDK or a source build. The [repository migration](designs/repository-layout.md) records the audit and verification scope, and the [deployment guide](../deploy/README.md) describes common infrastructure.

Superseded plans from earlier phases, migration inventories and superseded ADRs remain in [Git history before this cleanup](https://github.com/AnySwarm/anyswarm/tree/fb457bbfc8fc038ac8f2cfbbcfd1ab4a4e655b02/docs).

## Historical evidence

Current documentation covers supported behavior and active development. Historical experiment reports are retained at [their last tracked revision](https://github.com/AnySwarm/anyswarm/tree/207be6356c16e5fb60c4b3c5b236d7a98383f991/docs/experiments), with their original implementation, model, inputs, failures and limitations. New run registrations and reviewed conclusions belong in the originating Issue/PR; raw evidence remains in ignored local directories. See the [experiment workflow](workflows/experiment.md). Historical observations do not override the current SDK contract.
