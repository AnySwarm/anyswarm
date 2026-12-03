---
title: Overview
description: Run useful multi-agent workflows, inspect their evidence, and adapt collaboration with the AnySwarm TypeScript SDK.
section: GET STARTED
order: 0
---

AnySwarm is a TypeScript SDK and CLI for teams of Agents that need isolated workspaces, shared state, and inspectable results. A **Harness** defines the roles, collaboration and stopping rules. A **Runtime** runs the team, authenticates its Service calls and collects its records and artifacts.

## Start from a job

| Job | How members work | What to inspect |
| --- | --- | --- |
| [Repository handoff](quickstart.md) | Root delegates independent source inspection to children, checks their references and writes `report.md`. | The children’s file reads, returned findings and exported report. Generic Subagents does not independently certify its conclusions. |
| [AutoResearch](autoresearch.md) | Peers explore and review patches; a host-controlled Evaluator scores frozen candidates. | Candidate identities, reviews, training feedback and final evaluation. The current FrontierCS-2 path has additional requirements; a compact local configuration is still pending. |

The [interactive Trace replay](https://anyswarm.github.io/anyswarm/trace-demo/) needs no installation. It uses a reproducible test fixture to demonstrate inspection, not a live model or a validated run of either application above.

## Three paths through the examples

1. **Tier 1 — run a task or learn the SDK.** Use [Quickstart](quickstart.md) on your repository. To author a Harness, follow [First Harness](first-harness.md) → [Parallel Swarm](build-your-harness.md). The revised SDK tutorials require their matching source candidate; the pages state the package boundary.
2. **Tier 2 — applications and collaboration references.** Read [AutoResearch](autoresearch.md), then study [Subagents](harnesses/subagents.md), [TaskPool](harnesses/taskpool.md) or [Substrate](harnesses/substrate.md). These three topology entrypoints create their business Services locally, on top of the shared Runtime setup.
3. **Tier 3 — advanced source and integrations.** `super`, `code`, `harness-session` and individual Service examples are developer references. Code development is paused. [PeerMesh](harnesses/peermesh.md) requires Gitea, Mattermost, MySQL and its Board process; [Lead-Worker](harnesses/lead-worker.md) requires Gitea. See the [complete example catalog](../../examples/README.md).

## Understand the building blocks

Read [Core Concepts](concepts.md), then use the reference you need: [Sandboxes](sandbox.md), [Runtime](runtime.md), [Agents & Profiles](agents.md), [Host Gateway](gateway.md), [Services & Permissions](services.md), or [Trace Viewer](trace-viewer.md). An ordinary multi-agent Harness uses one Runtime for the team; Agents do not require separate host applications.

Local input is captured at the beginning of a Run and copied into private Sandboxes. Collaboration Services make shared state explicit. Exported artifacts and cleanup receipts are separate from business acceptance, and outputs do not automatically overwrite the input directory.

## Customize with your coding agent

The [copyable author prompt](build-your-harness.md#coding-agent-prompt) exports a real `parallel-swarm` project, reads its consumer `AGENTS.md` and installed SDK types, then adapts the workflow to your requirements. It does not use the AnySwarm maintainer instructions as your application guide.

Exact APIs and supported flags are in [SDK & API Reference](reference/api.md), [CLI Reference](reference/cli.md) and [Types & Source Map](reference/types.md). Check [Releases](latest.md) for published behavior. The [Architecture Manual](../architecture/INDEX.md) explains the implementation and its boundaries.
