---
title: What Burning 100B Tokens on Agent Swarms Taught Us
description: A versioned account of early AnySwarm architecture and author experience with long-running multi-agent workloads.
section: ESSAYS
order: 1
---

This essay records the architecture and author experience at
[revision 8aa851b](https://github.com/AnySwarm/anyswarm/tree/8aa851b147978e0a4ff610a7623cfbedaed471e1).
Its reference applications and isolation choices describe that revision. The
100B-token figure is the authors' account, without a public per-run cost audit
in this article. It is not a controlled comparison of collaboration strategies.
For current behavior, use the [SDK guide](../concepts.md) and
[implementation manual](../../architecture/INDEX.md). The next Core resource
model is under review.


> **TL;DR:** Let your Coding Agent write the **Harness**. Never let it improvise the **Runtime**.

## 1. Lessons from Burning 100B Tokens

Shortly after the formalization of Fermat's Last Theorem was completed, our team tried to push the frontier further using large-scale agent swarms. The intuition felt obvious at the time: single coding and reasoning agents had already gotten remarkably capable, so if we threw enough parallel compute at hard formalization and engineering problems, a swarm of dozens of agents ought to break through walls a single session never could.

We hit wall after wall. By the time we called it, we had burned through **100 billion tokens**—and failed.

What broke us wasn't that an individual model couldn't write a proof tactic or edit a module. What broke us was everything that happens *between* agents once a run stretches past the first hour. Three agents would read the same shared state and still independently spend twenty minutes constructing and submitting the exact same flawed approach, byte for byte. One agent would disprove a tempting assumption, yet an hour later, downstream agents were still building on the invalidated premise because stale context lingered alongside new receipts. Containers that timed out during teardown wiped uncommitted work.

Worst of all was trying to iterate. Every time we realized our coordination structure was wrong—say, shifting from flat peer claims to explicit decomposition and integration roles—we had to rip up and rewrite the underlying container plumbing, session lifecycles, tool permissions, and state synchronization all over again. And when a multi-hour run plateaued, staring at massive, tangled trace files left both us and our coding agents unable to answer basic questions: *Did the swarm stall because the task model was flawed, or because our queue locked up? Did all that inter-agent chatter produce useful progress, or just burn millions of tokens in circles?*

Looking across the open-source ecosystem over the past year, it became clear this wasn't just our pain. Single-agent architecture has largely converged—projects like **Pi** (with its minimal `read / write / edit / bash` core) and **DeepSeek Harness** (with its plugin microkernel) proved you don't need a bloated framework to run one capable agent. Yet the moment you step into **multi-agent swarms**, the ecosystem fractures completely, and everyone goes right back to reinventing infrastructure from scratch.

Like early applications written before operating systems existed—where every program had to manage its own memory, disk I/O, and scheduling—today's multi-agent projects keep rebuilding a fragile distributed runtime just to test a new coordination idea.

We built **AnySwarm** out of those scars. Instead of proposing yet another "one true orchestration framework," AnySwarm cleanly separates **how you run and isolate a fleet of agents (the Runtime)** from **how you organize them to collaborate (the Harness)**.

![Figure 1. A Harness defines coordination policy, while one Runtime manages isolated agent sessions and governs access to shared Services.](../../../website/public/blog/anyswarm-system-architecture.png)

*Figure 1. A Harness defines coordination policy, while one Runtime manages isolated agent sessions and governs access to shared Services. Agent archives and Service state remain independently inspectable; sandbox deletion follows confirmed export.*

---

## 2. Decoupling Runtime from Harness: Looking Beneath Today's Open-Source Systems

Why hasn't the community converged on a single multi-agent standard—and how can a minimal foundation unify systems that look nothing alike? Rather than repeating how existing projects describe themselves, it is much more revealing to dissect what they actually do under the hood.

Take three of the most compelling multi-agent designs from the past year: **SwarmChat**, **ScaleMAS**, and **DeepSeek's Super-agent**.

On the surface, they couldn't be more different. SwarmChat models collaboration as a Slack workspace for agents, complete with channels, threads, and role policies. ScaleMAS (from FAIR and Harvard) throws out peer-to-peer chat and central coordinators altogether: 128 asynchronous agents never speak to each other, interacting solely with a shared citation datastore. DeepSeek's Super-agent optimizes for continuous human interaction across IM and GitHub, pairing a persistent lightweight Router session with silent, isolated background Workers.

Strip away the surface abstractions, however, and every one of these systems is built from the exact same two layers.

These systems share several execution needs, though their actual process and isolation models differ. Whether an agent is waiting in a SwarmChat channel, exploring hypotheses in ScaleMAS, or executing a ticket as a Super-agent Worker, participants use **stateful Agent sessions with local tools**. Our SDK implementation at the referenced revision supplies a way to create those sessions on demand, keep its context alive across turns without burning tokens while idle (the exact reason SwarmChat built its blocking `swarmchat wait` command), inject course-corrections or interrupt a runaway turn mid-flight, proxy model requests without leaking credentials, and safely extract files when the work ends.

Important differences include **how shared state is modeled** and **how the outer loop schedules turns**:

- **SwarmChat** models shared state as rooms and read cursors, waking agents when matching messages arrive.
- **ScaleMAS** models shared state as an immutable graph exposing just three operations—`Publish` with explicit citations, `Search` capped at top-*k* results (ranked by relevance and citation count so context reading burden stays bounded as the group grows), and `Visit`—while its outer loop simply drives peers through parallel rounds.
- **Super-agent** models shared state as event triggers and thread subscriptions, using a persistent Router session for cold-start dispatch while routing follow-up events on subscribed threads directly to Workers.

Once you see this seam, the reason everyone keeps reinventing the wheel becomes obvious: existing implementations fuse a thin, task-specific coordination contract together with heavy execution, isolation, bridging, and logging plumbing.

AnySwarm splits the stack right along that seam. Everything homogeneous—sandbox lifecycle, persistent non-blocking session control (`spawn`, `send`, `interrupt`, `stop`), credential-free model and tool gateways, and artifact recovery—is pushed down into the **Runtime**. Everything expressive—what shared services exist, who talks to whom, and when a run finishes—stays in user-space as a lightweight **Harness**. Switching from a chat-driven team to a citation substrate no longer means building a new distributed system; it means swapping application-specific host control code. The required changes depend on the selected state and execution contracts.

---

## 3. Unified Services Over A2A: Future Software Will Be Apps Built for Agents

Once agents run in separate sandboxes, how should they coordinate?

The most common instinct is to wire up direct **Agent-to-Agent (A2A)** messaging—giving agents a `send_message(peer_id)` tool and letting them negotiate in natural language. In our own long-horizon runs, unstructured A2A was consistently where swarms fell apart. As concurrency grows, peer-to-peer chatter floods context windows, dilutes signal, and leaves the group without a single source of truth. Worse, **natural language cannot enforce deterministic invariants**. When Agent A tells Agent B *"I fixed the parser and tests pass,"* prose alone cannot enforce an atomic lock, validate a schema, check permissions, or verify that the test suite actually ran.

This led us to a broader conviction that shapes AnySwarm's core design: **in the future, most software we build will be apps written for agents.**

For decades, software like GitHub, Jira, Slack, and internal dashboards was built with humans in the inner loop—clicking buttons, claiming tickets, reviewing diffs, and resolving conflicts. As agents take over execution, humans are moving to the outermost loop: specifying an objective, a budget, or an evaluator. Inside the system, the primary users reading state, coordinating work, and producing artifacts 24/7 are hundreds or thousands of concurrent agents.

The interface changes from GUIs to structured calls, **but the classical fundamentals of software engineering matter more than ever**. When hundreds of agents collaborate, they still need transactions, leases, and optimistic concurrency control so they don't overwrite each other's work; they need caching and bounded pagination so shared state doesn't blow up context windows; and they need strict access control and objective verification gates so hallucinations don't poison the mainline.

This version exposes shared applications through **host-governed Services**. A chat adapter can implement peer messaging. Local files, Git credentials and allowed network endpoints still follow the selected execution and access policy.

In the CLI tool mode described here, the sandbox executor has selected local tools and a `swarm` command for permitted Service calls. On the host side, a Harness registers typed Services—whether that's a lease-backed task pool, a citation substrate, an authoritative benchmark leaderboard, or even a Slack-style chat room—defined by a JSON Schema `ServiceManifest` and an adapter.

Every call from a sandbox passes through AnySwarm's **Service Bridge**. Before touching business logic, the Bridge authenticates the container's token, validates input/output schemas, enforces per-profile ACLs, and injects an **unforgeable `caller` identity (`agentId`, `profile`, `runtimeId`)**. Payload fields cannot replace the authenticated caller on this route. Service grants control registered operations; filesystem and network policy govern other access paths. A submission Service can run the compiler or test suite against a captured candidate and reject broken work. Even chat becomes just another pluggable Service rather than a privileged runtime backdoor.

---

## 4. Designing for True Scale: Compute, Workspaces, and Why We Chose OpenSandbox

Isolating each agent in its own container while keeping API keys and external secrets strictly on the host is table stakes. The far harder systems question is **scale**.

Larger workloads raise capacity questions that require independent testing. This essay does not establish an accepted scale for AnySwarm: *Where does compute run? Where do massive codebases and intermediate workspaces live? How do you schedule, snapshot, and tear down thousands of environments across machines without losing work or choking a central controller?*

Answering this requires decoupling control, execution, workspace data, and service state so each scales along its own axis.

On the compute plane, rather than maintaining custom Docker shell scripts, we built AnySwarm's execution backend on top of **OpenSandbox**. What made OpenSandbox the right foundation is its clean architectural split between the **Lifecycle Control Plane** and the **Data Plane (`execd`)**. Provisioning, pausing, renewing, and destroying sandboxes go through the lifecycle API; once a sandbox is live, command execution, PTY streaming, and file operations talk directly to a lightweight Go daemon (`execd`) inside the environment, preventing the orchestrator from becoming an I/O bottleneck under heavy concurrency.

Local setup provisions OpenSandbox through Docker. Controllers can also use an existing OpenSandbox endpoint, with isolation and egress policy determined by that deployment. The Harness API stays the same when a trusted Sandbox Provider supplies the execution environment.

Managing **workspaces and data** across thousands of agents requires equal care. Cloning multi-gigabyte repositories from scratch for every exploratory agent—or mounting one mutable directory across dozens of concurrent writers—collapses quickly. Inside each sandbox, AnySwarm pairs a privileged lightweight supervisor (**Worker**) with the unprivileged **Agent** process to make file state explicit and incremental:

- Profiles can start with a read-only workspace (`writable: false`). A Harness can install a private file tree and enable writes through `runtime.files.replace` after a host Service has assigned work. This operation requires the expected complete tree digest and does not replace shared mounts.
- Mid-run, the Worker can briefly pause local writers to capture consistent file snapshots.
- At teardown, AnySwarm strictly decouples **Stop → Export → Delete**: the Worker halts the Agent process first, exports Session transcripts and declared required artifacts back to the host, and deletes the sandbox after the required archival is confirmed—preserving failed exports in a `cleanup: pending` state for recovery instead of silently destroying hours of compute.

Finally, Service state itself isn't trapped in host memory. Because AnySwarm abstracts Services behind clean adapters, a prototype can run a Service in-process (`inProcessService`) backed by SQLite, and later scale out to standalone HTTP microservices (`httpService`) backed by distributed databases, caches, or message queues—through another adapter. The provider interface, credentials, state and failure semantics must remain compatible; deployments and model-visible tool descriptions can still change.

---

## 5. Observability Built for Coding Agents

There is a blind spot in almost every multi-agent observability tool today: **they assume a human is the one reading the logs.**

In practice, as we iterated on swarms day after day, the primary engineer inspecting failed runs, hunting down bottlenecks, and patching Harness code wasn't a human squinting at browser tabs—**it was our Coding Agent**.

Once you design observability for a Coding Agent operating at cluster scale, dumping everything into a single flat `events.jsonl` file breaks down immediately. A large swarm run generates tens of thousands of model turns, bash outputs, and state transitions totaling hundreds of megabytes. Handing a monolithic JSONL dump to a Coding Agent blows through its context window before it can even form a hypothesis.

To make large-scale swarms genuinely debuggable by Coding Agents, This version stores application results and Runtime records separately. Runtime files live under `outputDir/<runtimeId>/`, and the application report identifies the associated Runtime. Records include:

1. **Per-Agent Partitioned Execution Archives.** Available native session history, tool invocations and declared exported workspace artifacts are stored under the corresponding namespace (`<runtimeId>/<agentId>/`), cross-referenced with sanitized model requests and streaming responses (`model-trace/`). Instead of grepping through gigabytes of interleaved noise, a Coding Agent can inspect high-level run summaries first, pinpoint an anomalous worker, and drill down into that single agent's trajectory on demand.
2. **Independent Service records.** Service calls are recorded in `service-calls.jsonl`. A Service adapter can export its own state for inspection in Trace. Recovery of business state depends on the Service and its backing store.

Combining **per-agent archives** with **Service records** can support systems-level diagnosis where the required observations were saved. Instead of merely checking whether an agent threw a syntax error, a Coding Agent can write a quick script over a run directory to answer structural questions:

- *Did throughput flatten because task decomposition was too coarse, leaving the queue starved while agents sat idle—or because a slow worker held onto a critical lease?*
- *Did the shared Message Board or Substrate Service become a lock-contention bottleneck under bursty writes?*
- *Agents exchanged ten thousand messages and search queries—did that communication actually get cited in accepted downstream work, or did the swarm just burn tokens talking to itself?*

And whenever a human *does* want to inspect a run visually, the exact same directory can be opened in AnySwarm's zero-dependency browser **[Trace Viewer](../trace-viewer.md)** (`anyswarm trace`), rendering parallel agent swimlanes, Service handoffs, and exported diffs side by side.

![Figure 2. Per-agent archives and independent Service records provide complementary views of a run.](../../../website/public/blog/anyswarm-run-observability.png)

*Figure 2. Per-agent archives and independent Service records provide complementary views of a run. This conceptual view shows how an investigation moves from a run overview to a selected agent and its related evidence.*

---

## 6. Putting It Together: Reference Harnesses on One Unmodified Runtime

This section describes the reference applications at
[revision 8aa851b](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/README.md).
The project later retired Personal (`super`) in
[#395](https://github.com/AnySwarm/anyswarm/issues/395). New Harnesses can start with `anyswarm eject example --dir ./my-harness`.

To test how far this separation of Runtime and Harness stretches in practice, we built orthogonal reference Harnesses on top of the exact same, unmodified `@anyswarm/core` Runtime—each targeting a distinct problem shape, topology, and stopping condition, driven through a deterministic CLI, TypeScript SDK, or programmatic JSONL RPC rather than a monolithic terminal UI.

**`AutoResearch` (`use-cases/autoresearch` — Leaderless Metric-Driven Optimization)** lets peers investigate a target, share candidate patches and review each other through the research Service. A trusted evaluator scores candidates. The Harness records the candidate identity and evaluation receipts for later inspection.

**`Code` (`use-cases/code` — Patch Delivery)** runs repository work in an isolated workspace. The Harness can run configured host checks before applying a patch. When checks are disabled or there is no applicable verifier, the result records the verification status separately.

**[Historical `Personal / Router`](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md) (Least-Privilege Scoped Delegation)** demonstrated how a persistent host Router can delegate background GitHub Issue/PR subtasks to short-lived, isolated sandboxes, granting each sandbox only the narrow Service permissions its subtask requires while keeping raw credentials and the host filesystem strictly outside worker containers.

| Reference Harness | Input | Harness Topology | Host responsibilities |
| --- | --- | --- | --- |
| **`autoresearch`** | Target Code + Evaluator | Leaderless Peer Swarm Converging on Objective Scores | Candidate ownership, peer review and evaluation |
| **`code`** | Repo + Task / Spec | Isolated Delegation + Deterministic Host Verification | Workspace capture, configured checks and patch application |
| **[Historical `super`](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md)** | Scoped GitHub / Inbox Events | Persistent Host Router + Least-Privilege Sandboxes | Scoped GitHub access and Draft PR approval |

The referenced revision also contains five focused reference topologies—[Subagents](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/subagents.md), [TaskPool](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/taskpool.md), [PeerMesh](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/peermesh.md), [Substrate](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/substrate.md), and [Lead-Worker](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/en/harnesses/lead-worker.md)—all running on the same Runtime.

---

## 7. Open Questions & Getting Started

Separating the Runtime from the Harness doesn't magically solve multi-agent intelligence—it clears away the infrastructure rubble so we can finally study the real problems cleanly.

Hard open questions remain in the layer above. How should task graphs reshape themselves dynamically when a local discovery invalidates upstream assumptions—the exact failure mode that haunted our 100B-token formalization runs? How should multi-tier storage and cross-swarm authentication work when runs span weeks across distributed clusters? We don't pretend AnySwarm answers those policy questions out of the box; our goal is to make testing a new answer take an afternoon of writing a Harness rather than a month of debugging container glue.

As models grow stronger, writing upper-layer coordination logic is becoming cheap enough that your Coding Agent can draft and iterate on a custom Harness directly from `@anyswarm/core` and `AGENTS.md`. What shouldn't be improvised from scratch every time is the runtime underneath.

AnySwarm is open-source under the MIT license:

- **Quickstart:** [Get Started with `@anyswarm/core`](../quickstart.md)
- **Interactive Trace Viewer (No Install):** [Try the Live Trace Demo](https://anyswarm.github.io/anyswarm/trace-demo/)
- **GitHub:** [https://github.com/AnySwarm/anyswarm](https://github.com/AnySwarm/anyswarm)
