# AnySwarm vocabulary

A **Swarm** is a system of members sharing one or more media. A human is optional. A **Program** defines how it is assembled and may include intervention policy. A **Run** is one execution. A **Host** is the trusted owner of admission, scheduling, effects and cleanup for its Runs.

| Term | Meaning |
| --- | --- |
| Policy | An author definition with setup, optional serialized callbacks and an optional fixed batch. It runs on the Program Host. |
| Member | The Agent reference and its display name returned by the author API. Authority comes from the reference. |
| Turn | An Activation reference annotated with whether setup submitted the input. |
| Access | A selected set of operations, grants and native tool routes from a single Medium declaration. |
| Delivery | An opaque per-Run handle for a recipient-bound reservation. Settlement or refusal is matched to one exact Turn. |
| Input receipt | A trusted executor’s observation at an explicitly advertised session or client boundary. |
| Operation | One logical Medium invocation. An operation ID identifies a request across eligible retries and each attempt has a separate ID. |
| Setup | One initialization barrier. Successful return opens dispatch. |
| Controller | Optional trusted function in a Program. It can intervene after opening. Its return ends that policy only. |
| Agent | Run-scoped member identity with a generation. A member may be idle. |
| Activation | One bounded execution for a start, explicit input or an unread change interval. |
| Executor acceptance | A positive dispatch reply for one Activation. This is distinct from input queuing, native client emission, final output and business acknowledgement. |
| AgentPort | Authority scoped to a live activation. |
| Medium | Domain state or environment exposed through named operations. |
| Topic | A named stream or transaction scope within a Medium. |
| Binding | Versioned operation grants for one Agent and Medium. |
| Delegation | Template permitting bounded direct child creation, grants and first start. |
| Subscription | One reader's interest and acknowledged prefix on one source. |
| Wake | A reference to an interval, independent of actual reads. |
| Read proof | A token for acknowledging a page read by this activation under this grant. It proves no semantic understanding. |
| Request | Caller-supplied identity scoped to a principal. Reuse with changed intent conflicts. |
| Operation | Host-selected logical execution of a command, distinct from a physical attempt. |
| Receipt | Recorded outcome, including unresolved effects. |
| Profile | Deployment choice of Provider, Executor, capability requirements, grant ceiling, optional external controls and publication. |
| Workspace | A project directory selected by deployment name. It may outlive every member using it. |
| Lease | A Provider allocation for one Agent generation. Its private resources are reclaimed independently of a shared Workspace. |
| Adapter | Trusted code implementing a port for a concrete environment or protocol. |
| Provider | Acquires, identifies and releases a specific resource lease. |
| Executor | Opens a member, dispatches a turn and confirms execution status or uncertainty. |
| ArtifactSink | Freezes a stopped resource and publishes an immutable result before release. |
| Gateway | In-process request admission for participating model calls only. |
| Handle | Operator access to one Run. Give observers only the read-only projection. |
| Observation epoch | One continuous source of observations. Recovery begins a new epoch. |
| Record | Exported structural facts, coverage and a report for offline inspection. |
| Quiescent | No eligible work right now. A business completion decision is still required. |

See the [execution manual](docs/architecture/30-swarm-program.md) and [migration decisions](docs/architecture/31-program-cutover.md).


## Live control terms

- **Launch**: a project/request reservation made before a background owner forks. It has its original deadline and becomes associated with a real Run only after allocation.
- **Owner**: the local process holding one interactive Run's existing Host/Handle. CLI and MCP are reconnectable clients, not schedulers.
- **Goal revision**: the versioned shared instruction. A member's admitted revision, confirmed settlement and independently checked outcome are distinct.
- **Redirect**: withdrawal of obsolete queued work and a writer fence before any conflicting replacement. It never undoes existing files.
- **Continuation evidence**: an ordinary shared file changed after a completed round; its hash proves change, while task correctness needs an independent check.
