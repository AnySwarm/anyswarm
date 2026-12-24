---
title: Overview
description: Run local multi-agent tasks, build isolated Harnesses with the TypeScript SDK, and inspect existing run records.
section: GET STARTED
order: 0
---

Use the [AnySwarm CLI](reference/cli.md#freeswarm-from-an-existing-session) to start Codex or Pi peers on a task in an existing project without Docker. For isolated execution and replay, follow the OpenSandbox workflow below.

AnySwarm provides a CLI for local multi-agent tasks and a TypeScript SDK for custom Harnesses in one package (`@anyswarm/core`). The isolated Harness path provides **OpenSandbox execution**, **host-enforced shared Services**, and **inspectable traces**.

- A **Harness** is the TypeScript program you write: it defines the shared Services, Agent Profiles and permissions, orchestration loop, and acceptance checks.
- A **Runtime** manages the Agents created by that application. Its isolated path allocates OpenSandbox execution, retains host credentials, authenticates Service calls and collects declared artifacts. Inspect the close receipt for evidence and cleanup status.

## Explore without installing

Open the [Live Trace Demos](https://anyswarm.github.io/anyswarm/trace-demo/) in your browser to inspect real multi-agent runs — zoomable swimlanes, authenticated Service calls, and exported artifacts — with zero local setup.

## Recommended reading path

1. **[Quickstart](quickstart.md)** — Install `@anyswarm/core`, initialize local OpenSandbox, run your first multi-agent task, and inspect it in `anyswarm trace`. (Using Claude Code or Codex? Point it to the dedicated [Agent setup runbook](../../SETUP.md).)
2. **[Current SDK concepts](concepts.md)** — Runtime, Profiles, Agent sessions, Services and recorded execution.
3. **[Build your first SDK Harness](first-harness.md)** — Write a minimal two-agent Harness in TypeScript with a host Service, read/write role permissions, and byte-verified output.
4. **Core SDK reference** — Deep dive into [Runtime](runtime.md), [Services](services.md), [Sandboxes](sandbox.md), [Agents & Profiles](agents.md), [Host Gateway](gateway.md), and [Trace Viewer](trace-viewer.md).
5. **[AutoResearch application](autoresearch.md)** — Inspect candidate publication, peer review and host-controlled evaluation in an existing application.
6. **[How to Design a Harness](harnesses/index.md)** — A practical design framework for mapping your own problem onto Services, Profiles, orchestration, and events, illustrated by three core topologies ([Subagents](harnesses/subagents.md), [TaskPool](harnesses/taskpool.md), and [Substrate](harnesses/substrate.md)).

## One package: SDK + CLI

`@anyswarm/core` ships both the host CLI and the TypeScript SDK:

| Surface | What it covers | Reference |
| --- | --- | --- |
| **CLI** | Local `anyswarm start`, `send`, `list` and `close`, plus `setup`, `doctor`, `update`, `run`, `eject`, `trace` and built-in `--harness` runners | [CLI Reference](reference/cli.md) |
| **Core SDK** | `createRuntime`, `createSandbox`, `ServiceRegistry`, `runInput`, `runWithReport`, `createHarnessSession` | [SDK & API Reference](reference/api.md) |
| **Types** | Public Runtime, Service, Profile, event, and verification contracts | [Types & Source Map](reference/types.md) |
