---
title: Overview
description: Learn what AnySwarm solves, how the docs follow the six core building blocks, and where to jump in.
section: GET STARTED
order: 0
---

**`anyswarm`** (`@anyswarm/core`) is a local-first framework for building, isolating, and observing multi-agent systems.

It cleanly separates **how your agents collaborate** from **how they are isolated and run**:

- **You write the Harness** — deciding the roles, shared coordination Services, and orchestration logic.
- **AnySwarm provides the foundation** — isolated containers (Sandboxes), the run control plane (Runtime), the trusted Host Gateway, and the built-in browser Trace Viewer.

The TypeScript SDK, host `anyswarm` CLI, in-sandbox `swarm` CLI, and `anyswarm trace` all ship in one `@anyswarm/core` package.

## How the docs are organized

The guide walks through the **six building blocks** from the homepage one by one, then puts them together in two hands-on tutorials:

1. **Get Started**: [Quickstart](quickstart.md) (install and run your first swarm) → [Core Concepts](concepts.md) (the big picture in 2 minutes) → [Essay: What Burning 100B Tokens Taught Us](blog/100b-tokens.md) (why Runtime, Host Services, and Coding-Agent observability are separated).
2. **Core Building Blocks**:
   - [Sandboxes](sandbox.md) — per-Agent sandboxes, network policies, resource limits, and Kubernetes deployment.
   - [Runtime](runtime.md) — creating a run, syncing files, subscribing to events, live updates, clean shutdown, and durable recovery.
   - [Agents & Profiles](agents.md) — role templates, persistent sessions, sending messages, interrupts, session controls, and compaction hooks.
   - [Host Gateway](gateway.md) — how Service Bridge and Model Gateway guard identity, schemas, callbacks, and API keys.
   - [Services & Permissions](services.md) — why coordination uses host Services instead of local tools, wrapping your own classes or HTTP APIs, and static/dynamic permissions.
   - [Trace Viewer](trace-viewer.md) — interactive swimlane demo right in the docs, plus launching `anyswarm trace` locally or over SSH.
3. **Tutorials**:
   - [Build Your First SDK Harness](first-harness.md) — build a two-Agent interactive handoff app using the standard `Harness` contract.
   - [Build a Swarm Harness](build-your-harness.md) — build a parallel multi-agent Research Swarm step by step.
4. **Built-in Harnesses**: [Choose a Harness](harnesses/index.md) — run or adapt `Subagents`, `TaskPool`, `PeerMesh`, `Substrate`, and `Lead-Worker`.
5. **Reference & Releases**: [SDK & API Reference](reference/api.md) · [CLI Reference](reference/cli.md) · [Types & Source Map](reference/types.md) · [Releases](latest.md) · [Changelog](changelog.md).

> Looking for internal implementation details or maintainer specs? See the repository's [Architecture Manual](https://github.com/AnySwarm/anyswarm/blob/main/docs/architecture/INDEX.md).
