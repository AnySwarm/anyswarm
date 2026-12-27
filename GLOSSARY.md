# AnySwarm glossary

These terms describe the current implementation. Read [How AnySwarm works](docs/en/concepts.md) for the relationships and the [implementation manual](docs/architecture/INDEX.md) for exact behavior. TaskPool terms apply to that Harness and its domain Services; they are not prerequisites for using the Core SDK.

## Swarm Program SDK

| Term | Meaning |
| --- | --- |
| **Program** | A setup function and optional continuing policy. Setup returning opens the dispatch barrier. |
| **Controller** | Optional code that observes and intervenes in a Run. A Run can proceed without one. |
| **Medium** | A named interaction surface with authorized operations. Managed state and ordered change delivery are explicit capabilities. |
| **Activation** | One bounded opportunity for an Agent to execute. Waiting between activities does not consume an execution permit. |
| **Host** | The trusted owner of the Run, scheduling, admission and resource reconciliation. |
| **Run** | One execution of a Program with its own members, authority, budgets and terminal decision. |
| **Profile** | A deployment's named choice of Provider, Executor and permitted capabilities for a member. |
| **Provider** | Owner of resource allocation, lookup and release evidence. |
| **Executor** | Driver that opens a member session, executes activations and reports actual termination. |
| **Lease** | A resource assignment tied to one deployment and member generation. |
| **Session** | A member's execution context across activations. |
| **Model Gateway** | A shared admission point for model requests from authorized activations, with its own concurrency and usage limits. |
| **Model operation** | One logical request by a member, identified across retries independently of the activation that submitted it. |
| **Reservation** | The declared upper bound held against a usage budget until the operation can be reconciled. |
| **Checkpoint** | A durable record of the prepared membership, execution budget and consumption progress needed to resume an autonomous Run. |
| **Observation epoch** | The lifetime of one continuous source of Run observations. Recovery begins a new epoch. |
| **Receipt** | Evidence tied to a logical operation. It can identify a prior commit even when the original reply was lost. |
| **Writer** | A currently authorized process tree whose termination must be confirmed before its workspace can be reused. |

See the [Program manual](docs/architecture/30-swarm-program.md). The terms below describe the sandbox Runtime and applications.

## Core and SDK

| Term | Meaning |
| --- | --- |
| **Controller** | The application code that decides how Agents start, receive work, exchange results and finish. In the current SDK the Harness hosts this logic. |
| **Harness** | The host application that composes Profiles, Services and a collaboration policy. It chooses when to create Agents, route work, check results and finish. |
| **HarnessContext** | The SDK-supplied argument to `Harness.run`. It carries captured input, the Run signal, and the registration callbacks for business input, observations and questions. |
| **HarnessSession** | The public handle for one foreground Harness Run. SDK and RPC clients share its admission, member controls, questions, live state and completion. |
| **Core** | The reusable library exposed through the `@anyswarm/core` package. Its root entry provides Sandbox and Runtime creation, Service author APIs and public types. |
| **Runtime** | One live Core instance managing its Agents, capacity, authenticated Service access, input delivery, observation and cleanup. |
| **Run** | One execution of a Harness, identified by the HarnessSession’s `runId`. It can use zero or more Runtimes, each with its own identity. |
| **Agent** | A Runtime-owned execution identity with its own Sandbox, working directory and Session. A settled Agent can receive another input. |
| **Profile** | A named Agent configuration containing its added system prompt, model, image, local tools, Service grants and optional control/file settings. Runtime creation captures its definition. A host can register additional immutable definitions during the Run. |
| **Backend** | The execution and resource integration used by the Runtime. The Runtime resolves the executor during assembly and uses a Sandbox Provider to allocate and control Agent resources. |
| **Executor** | The Agent implementation running inside the Sandbox: a supported Pi or Codex version, or an image-installed adapter. Capabilities such as context fork differ between executors. |
| **Sandbox** | An Agent's isolated execution environment. The public `createSandbox` factory registers reusable OpenSandbox connection settings or a trusted Provider implementation. |
| **Worker** | The container image and guest-side programs that implement the AnySwarm execution protocol, tools and selected executor. |
| **Sandbox Provider** | Trusted integration implementing Sandbox readiness, allocation, Worker transport, file transfer and cleanup. The default Provider connects through the OpenSandbox API. |
| **Slot** | One unit of a Runtime's configured Agent capacity. An idle or settled Agent still occupies it; confirmed cleanup releases it. |
| **Session** | An Agent's conversation and executor context retained across input turns. A Session is distinct from the current execution activity. |
| **Agent session controls** | The Runtime's `session` methods for one Agent's effective settings, messages, statistics, compaction, retry and queues. A HarnessSession exposes the operations the Harness has authorized for its members. |
| **Working directory** | An Agent's project files, private by default. A Harness can explicitly select a shared workspace or publish files through its Services. |
| **Service** | A named business capability with an operation interface and an adapter. Its business implementation may hold collaboration state or run in an existing application. |
| **Service Registry** | Host collection of Service definitions, names, and default tool modes used to assemble a Runtime. |
| **Tool** | An executor-native function. A backend provides local tools such as file operations. A Service tool calls a granted operation through the Host Bridge. |
| **Service reply** | The business result or public error with optional content and Bridge metadata identifying the logical operation, attempt and outcome. |
| **Bridge** | The trusted host boundary that authenticates Agent calls, discovers permitted operations, validates requests and invokes Service adapters. |
| **Model gateway** | The host handler for configured model requests, credentials, access checks and traces. It shares the Runtime callback listener with the authenticated Service Bridge and checks its own scoped credentials and budgets. |

## Inputs, observations and results

| Term | Meaning |
| --- | --- |
| **Request ID** | A caller-supplied identity for an operation that supports deduplication. Retry an uncertain request with the same identity and parameters. |
| **Input receipt** | The result of submitting input: accepted, unknown, or conditionally not accepted. An accepted receipt describes admission, not task correctness. |
| **Steer** | Input offered while the Agent is working, subject to the executor's supported steering modes. It is the default `send` mode. |
| **Follow-up** | Input queued for a subsequent execution opportunity. The API spelling is `followUp`. |
| **Settled** | The executor has stopped automatically continuing its current activity. The Agent, Session and Slot remain; the Harness still decides whether the task succeeded. |
| **Runtime event** | A live notification delivered through `onEvent`. Query current state through `get`, `list` or `runtime.state`. Persisted Worker ordering belongs to Run diagnostics. |
| **Business outcome** | The Harness's decision that its job completed, failed or was cancelled. It is recorded separately from cleanup and artifact verification. |
| **Artifact verification** | A host check of exported results. The bundled application finalizer records whether the configured check passed, failed, timed out or was not requested. |
| **Cleanup receipt** | A statement of confirmed execution/resource cleanup and anything pending or retained. A timeout does not prove that a resource was destroyed. |

See [Runtime](docs/en/runtime.md), [Agents & Profiles](docs/en/agents.md), [SDK & API Reference](docs/en/reference/api.md) and [types reference](docs/en/reference/types.md) for the actual method signatures and status values.

## TaskPool domain

TaskPool organizes work through a Mission and exclusive Task ownership. The current contracts are described in [Mission and Task](docs/architecture/03-mission-task.md), [Services](docs/architecture/04-services.md) and [Workspace](docs/architecture/05-workspace-continuity.md).

| Term | Meaning |
| --- | --- |
| **Mission** | The shared objective, resource boundary and final acceptance scope. A Mission is not taken as a Task. |
| **Task** | A bounded responsibility with its own objective, deliverable and completion conditions. It has at most one current executor. |
| **Execution** | The authorized interval in which one Agent owns a taken Task, including its finalization and cleanup. This domain object differs from a Core execution observation. |
| **Take** | Acquiring exclusive current responsibility for an eligible Task. Proposing a Task does not reserve it. |
| **Finish** | Ending the current Execution with an explicit outcome such as done, incomplete, blocked or cancelled. |
| **Material** | Versioned, immutable shared research content or attachments with production and use provenance. Publication alone does not establish usefulness or truth. |
| **Workspace** | The Mission's public project repository, including current main and immutable saved revisions. It is distinct from an Agent's private directory. |
| **Revision** | An immutable Workspace file version with explicit ancestry. Revision numbering alone does not establish ancestry. |
| **Main** | The current shared integration revision. Saving a revision does not advance main. |
| **Candidate** | An ordinary proposed file at a fixed Workspace revision and path, not an additional stored entity. |
| **Judge / CheckResult** | A checker and its result tied to immutable inputs and a configured checking environment. A diagnostic pass is separate from Task completion and Mission acceptance. |
| **Mission submission** | A fixed final delivery selected for acceptance, containing current main and an explicit Material selection. |
| **Handoff** | Continuing through public Task state, Materials and saved files after an earlier Agent ends. |
| **Dependency** | A genuine prerequisite for a Task, rather than a proposal-origin or management relationship. |
| **Dispute** | A reasoned question about a particular Material claim or section. |
| **Supersession** | Explicit replacement of a whole Material by a self-contained successor while retaining history. |

GitHub development Issues and PRs are engineering records, separate from research Tasks and Missions. The word “goal” can describe an objective; it does not introduce another Core object. Pending design terms belong in their Issue-linked design until the corresponding API is implemented.
