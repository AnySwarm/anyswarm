---
title: Core Concepts
description: The current SDK concepts and the lifecycle of an isolated multi-agent run.
section: GET STARTED
order: 2
---

This page describes the currently implemented isolated SDK. Its public application entry is named **Harness**. The local peer CLI has a separate execution path and is covered in the [CLI reference](reference/cli.md#freeswarm-from-an-existing-session).

## Current SDK concepts

| Building block | What it does in one sentence | Deep dive |
| --- | --- | --- |
| **Runtime** | The live control plane (`createRuntime()`) for one run: manages Agents, syncs files, streams events, and cleans up safely. | [Runtime](runtime.md) |
| **Services** | Shared host capabilities — boards, task pools, evaluators, or verifiers. Agent A writes through a Service, Agent B reads it, enabling cross-sandbox collaboration. | [Services](services.md) |
| **Sandbox** | Runs each Agent in an isolated OpenSandbox container with its own private workspace and resource limits. | [Sandboxes](sandbox.md) |
| **Agent & Profile** | A **Profile** defines startup configuration. An **Agent** is a Runtime-owned instance with identity, status, permissions, a working directory and an executor Session retained across turns. | [Agents & Profiles](agents.md) |
| **Host Gateway** | The host routes for configured model requests and Service calls. They hold upstream credentials and validate authenticated caller identity, current grants and schemas. | [Host Gateway](gateway.md) |
| **Trace Viewer** | Displays available model, tool, Service and artifact records. Run `anyswarm trace` to inspect the timeline and original evidence; missing records remain unknown. | [Trace Viewer](trace-viewer.md) |

Your **Harness** is simply the host-side TypeScript program you write: it defines the Services, declares the Profiles and permissions, orchestrates when Agents act, and decides when the job is done.

## What happens during a typical run

1. **Set up the stage:** Your Harness registers shared Services (such as a handoff store or research board), defines role Profiles and Sandbox limits, and calls `createRuntime()`.
2. **Spawn agents and assign work:** Call `runtime.spawn()` to boot isolated Agents and `runtime.send()` (or `runInput()`) to give them tasks. Agents start idle and never spend tokens until you send input.
3. **Collaborate across sandboxes:** Each Agent works locally inside its own container using file and shell tools. Its authorized Services can expose native tools, code proxies or the `swarm` CLI. The Bridge authenticates `ServiceCaller`, checks current permissions and schemas, dispatches the adapter and records the result. The adapter owns its business rules. File and network access follow the actual sandbox policy.
4. **Observe, verify, and close cleanly:** Your Harness watches progress via `runtime.onEvent()`, steers or interrupts Agents if needed, runs independent host acceptance checks, and calls `runtime.close()`. Runtime confirms execution stop, archives the Session and declared artifacts, then deletes owned containers. Inspect the receipt for missing evidence, export failures or pending cleanup.

---

**Next:** put these concepts into code in **[Build your first SDK Harness](first-harness.md)**, then explore each building block starting with **[Runtime](runtime.md)**.
