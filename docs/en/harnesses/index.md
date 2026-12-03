---
title: Choose an example
description: Choose a useful first task, SDK tutorial, application, collaboration reference, or advanced integration with explicit prerequisites.
section: EXAMPLES
order: 10
---

A **Harness** defines how a team divides work, shares information, checks results and ends. Choose an example by the job you want to do, then read the underlying collaboration policy. The [example catalog](../../../examples/README.md) owns the complete source, dependency and status inventory.

## Three tiers

| Tier | Purpose | Examples |
| --- | --- | --- |
| **1 · Start and learn** | Run one useful task; learn the SDK in two steps. | [Repository handoff with Subagents](../quickstart.md); [First Harness](../first-harness.md) → [Parallel Swarm](../build-your-harness.md). The revised SDK exports need their matching source candidate. |
| **2 · Applications and reference topologies** | Explore an application or adapt a collaboration mechanism. | [AutoResearch](../autoresearch.md), with its current FrontierCS-2 setup; [Subagents](subagents.md), [TaskPool](taskpool.md), [Substrate](substrate.md). |
| **3 · Advanced source and integrations** | Study a protocol, daemon or external service integration. | `super`, `code`, `harness-session`, focused Service examples; [PeerMesh](peermesh.md) and [Lead-Worker](lead-worker.md). Code development is paused. |

## Know the prerequisites before you choose

All live Agent examples need OpenSandbox, a compatible Worker/executor and model access. `anyswarm setup` prepares the common Runtime deployment. It does not deploy each application’s external services.

| Examples | Additional facilities |
| --- | --- |
| First Harness, Parallel Swarm, Subagents, TaskPool, ordinary Substrate | Their entrypoints create in-process Services and local stores. No additional business service deployment. |
| AutoResearch / FrontierCS-2 | Linux x86-64, Git LFS, Python, local Docker, prepared benchmark/checker images and the configured K3 route. See its [current requirements](../autoresearch.md). |
| PeerMesh | Gitea, Mattermost, MySQL and the upstream Board process. |
| Lead-Worker | Gitea; optional dynamic mode also needs the checking Service and candidate verifier image. |
| Optional Lean workloads | Their checker/toolchain and, where configured, [Mathlib Search](../../../examples/services/mathlib-search/README.md). |

PeerMesh and Lead-Worker require an OpenSandbox deployment enforcing Git network allowlists with `dns+nft`. See [deployment ownership](../../../deploy/README.md).

## Run or adapt a Harness

Follow [Quickstart](../quickstart.md) to produce `report.md` from your repository with the existing `subagents` entrypoint. Built-in names also include `autoresearch`, `taskpool`, `peermesh`, `substrate`, `lead-worker`, `notes` and `messages`; each loads its example’s standard Harness module and still needs its configuration and prerequisites.

The shared CLI handles loading, initial directory capture, session lifecycle and RPC framing. The example owns its roles, Services and acceptance. Private Sandbox copies do not stay synchronized with the original directory, and exported results do not automatically overwrite it.

To customize, use the [SDK tutorials and author prompt](../build-your-harness.md), respecting the version boundary documented there. An ordinary team shares one Runtime. Task completion, independent business acceptance, export and cleanup remain separate facts.

## Five collaboration patterns at a glance

| Harness | How the team collaborates | Shared Services | Final output |
| --- | --- | --- | --- |
| **[Subagents](subagents.md)** | **Hierarchical delegation**: `/root` splits goals, spawns child Agents on demand, exchanges mailbox messages, and integrates results | Member tree & mailbox (`collaboration`) | Integrated final reply and collected files |
| **[TaskPool](taskpool.md)** | **Competitive task queue**: workers start read-only, claim exclusive timed tasks to unlock writes, and rotate cleanly on finish or timeout | Task queue (`task`), shared notes (`context`), versioned workspace (`workspace`), optional `judge` | Published findings and merged workspace revisions |
| **[PeerMesh](peermesh.md)** | **Flat engineering team**: no central manager — peers declare what they're working on without locks, coordinate in chat, and open personal-branch PRs verified by the host | Shared board, team chat/DMs (Mattermost), and Git (Gitea) | Host-verified `main` branch and per-peer Git archives |
| **[Substrate](substrate.md)** | **Shared citation store**: no queues or DMs — equal peers explore in parallel, publish immutable findings to SQLite, and build on each other via explicit citations | Append-only SQLite store (`publish` / `search` / `visit`) | Findings, citation graph, and files (plus optional Lean proof checks) |
| **[Lead-Worker](lead-worker.md)** | **Directed feedback loop**: one Lead sets direction while workers claim subtasks and ship Git commits; the board enforces reading feedback before new directions and reading directions before delivery | Transactional SQLite board + Git (Gitea) | Byte-verified Git deliveries and feedback records |

## What happens when two Agents want the same work?

- **TaskPool**: **Strictly exclusive**. Only the winning Agent unlocks file writes and continues using the model; others stay read-only and pick another task.
- **PeerMesh**: **Advisory board, negotiated in chat**. Multiple peers can register overlapping areas without locking and coordinate via channels or DMs.
- **Lead-Worker**: **First-come permanent claim**. A SQLite transaction locks one permanent owner per subtask with no timeout or reassignment.
- **Substrate**: **No claims at all**. Peers explore freely and cite earlier findings to build cumulative progress.
- **Subagents**: **Split by the parent**. The parent divides responsibilities and guides or interrupts children directly.

## Designing your own MAS from requirements

When none of the five built-in templates fits your task verbatim, work backward from four concrete design choices:

| Design decision | What your task needs | Recommended pattern |
| --- | --- | --- |
| **1. Shared state & Services** | Lightweight local experiments / transactional history & citation queries / existing Python, Go, or verifier services | Plain TS class (`createInProcessAdapter`) / host SQLite Service / external HTTP Service (`createHttpJsonAdapter`) |
| **2. Communication style** | Open-ended knowledge sharing / explicit parent-child handoffs / urgent mid-turn course corrections | Shared blackboard or citation store / directed mailbox turns / `send({ mode: 'steer', wakeIfIdle: false })` so idle agents aren't woken unnecessarily |
| **3. Division of labor & conflicts** | Strict single-writer edits / flat peer negotiation / open parallel exploration | Read-only start + timed exclusive lease + `files.replace({ writable: true })` / personal Git branches + PR verification / unrestricted exploration + explicit citations |
| **4. Control loop & verification** | No hung waits, no empty deliveries, no leaked containers | Always bound turns with a timeout and fail fast on `error` / unexpected `exit`; verify `settled.outcome === 'completed'`, **independent business deliverables**, and **`receipt.cleanup === 'complete'`** separately |

> **Ready to build one?** Start small with **[Your First SDK Harness](../first-harness.md)**, or follow **[Build a Swarm Harness](../build-your-harness.md)** for a complete multi-agent Research Swarm implementing all four principles.
