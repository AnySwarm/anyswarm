# 30. Swarm Program execution

The [author guide](../en/swarm-program.md), [Chinese guide](../zh/swarm-program.md) and [two-member example](../../examples/swarm-program/index.ts) use the same public package as the tests. M1 covers one active Node.js host. All scripts, deployment configuration, adapters and Program callbacks in that process are trusted code. An untrusted tool client gets only a host-selected Agent port. The in-process fixtures cannot isolate arbitrary JavaScript, guarantee CPU preemption, or constrain an external shell.

## Entrypoints and boundaries

| Import | Principal | Responsibility |
| --- | --- | --- |
| `@anyswarm/core/build` | Program author | Define a typed setup and optional controller. This entry imports no runtime. |
| `@anyswarm/core/run` | Deployment and operator | Create a Host, plan, start, supply explicitly permitted input, export, stop and review. Give observers only the frozen `readOnly(handle)` projection. |
| `@anyswarm/core/analysis` | Offline reader | Decode recorded facts and check the recorded invariants. The module uses no host or adapter imports. |
| `@anyswarm/core/adapters` | Trusted implementer | Integrate Provider, Executor, Medium and ArtifactSink. Includes local scripts and an explicit JSON tool allowlist. |

The package root also exports `defineSwarm`, `createHost`, `readOnly` and `openRecord`. Its facade lives in src/core/index.ts. The existing sandbox implementation now lives in src/core/runtime.ts and remains the execution path of the bundled Harness applications. The package root selects and passes the sandbox driver into both creation and recovery so each path uses the same deployment. Choosing the focused imports avoids loading that deployment stack. There is no forwarding from a Program to Harness.run, no implicit service registration and no conversion of old Run records into Program records.

To migrate, split application initialization from continuing policy. Replace application-owned polling and forwarding with named mounts, explicitly versioned topic grants and subscriptions. Register each Profile with a Provider and Executor. Give existing remote services an attached adapter only when their inability to participate in a local transaction is acceptable. Rebuild analysis consumers against a versioned Run record. The [additional patterns](../../examples/swarm-program/patterns.ts) show independent consumers, delegated agents and custom transactions.

## Establishing the Run

The caller chooses finite integer limits per Run. Zero is permitted for subscriptions and redeliveries. Unsupported values are rejected before admission. Plan checks the supplied limits without executing setup. Profile discovery, capability checks and binding validation occur during actual assembly. The caller supplies a trusted program version for deployments where different closures share function text. A start identity uses its host namespace and request ID. Within a host the fingerprint includes program identity, input and limits. A repeated start retrieves the same handle. Reusing that ID for a different fingerprint conflicts. A private on-disk Run directory, when enabled, is created exclusively and cannot start a second execution.

The supervisor registers the handle before invoking setup. Setup can build the graph and queue initial activations while dispatch is closed. A rejected setup cancels staged work and starts cleanup. An asynchronous allocation that is still outstanding at the setup barrier prevents opening. A final change selected while preparing is a candidate until setup succeeds. After setup the capability expires. The Run opens, the scheduler starts, and the optional controller can watch and submit authorized commands. A normal controller return ends its policy. An unhandled policy exception closes the Run as failed. With no eligible work the host becomes quiescent until input, a change or the deadline. Disconnecting a watch never stops an activation.

All mutating commands have a request ID. Commands reserves a promise keyed by trusted subject and request ID before executing a handler and compares a fingerprint including action, target and parameters. This also joins concurrent retries. A downstream operation gets a host-generated identity. Each actual Medium invocation receives a separate attempt identity. Lookup is read-only. In-memory command entries and retained Run handles live for the lifetime of the Host. Use a bounded deployment lifetime. The durable review path can recover persisted Medium outcomes, not every in-memory command or the continuation of a JavaScript function.

## Identity and control

The registry creates Run-scoped references with a generation. Service credentials, URLs and host control ports never come from a tool payload. A binding replaces the whole Agent × Medium grant set under an expected version, starting at zero. It intersects the deployment Profile ceiling when supplied. A stale update conflicts, even after revocation. Access is checked on every operation. A fresh authority check at managed commit and before dispatch prevents a queued stale grant from taking effect. Subscription cancellation and read proofs follow that binding version.

Delegate templates have a specific issuer, a Profile marked delegable, named grant presets, an initial-start flag and a cumulative limit. The host reserves the child slot and the Run slot synchronously. A child starts without delegated grants. Its creator can bind only its own child and only permissions still held by the creator. A first start carries no user-supplied message. Dispatch checks the original authority again. Creator retirement or source revocation invalidates derived grants. Independent administrator-managed bindings remain. Creation is charged until absence is proven. Children remain owned by the Run. The deployment must inspect the tools and network privileges of any Profile it marks delegable.

AgentPort is scoped to a live activation. dispatchTool accepts JSON with method and args and rejects extra caller fields. The transport is responsible for authenticating the connection and choosing the port. In-process code is trusted even when it uses this same API. A driver must report the actual end of execution and cannot rely on a model's statement of completion.

## Scheduling and wakeups

The scheduler separates resident membership, queued work, execution permits and total dispatches. An explicit input occupies queue capacity. An automatic reason is an unread interval, with one eligible position per idle member and no allocated input per update. Each Agent has at most one live activation. The member ring rotates on dispatch and each member rotates between its explicit FIFO and pending subscriptions. Immediate completions yield to the event loop after a burst of 64 grants. A blocked or unknown activation retains its permit until positive termination evidence arrives. An interrupt request alone is insufficient.

A Medium commit triggers a refresh. A periodic scan (100 ms by default) and a settlement scan also re-read the durable source. A subscriber starts at the current tail, the beginning or an exclusive cursor for this source and generation. The dispatched window contains references and cursors. Reading returns a contiguous page and one proof scoped to member, activation, subscription and binding. Acknowledging the issued page advances the prefix. A later page requires its own request ID. A turn with no progress consumes the bounded redelivery allowance. Blocked subscriptions stop moving. Truncated history reports a gap and requires explicit recovery. This is at-least-once access under continuing authorization, sufficient retention, available permits, remaining budget and a functioning host. It does not guarantee business progress or exactly-once execution by an external model.

An Executor can notify settlement directly. Otherwise the scheduler polls status at 10 ms while a turn is active, and requests interruption on the configured turn timeout. A trusted executor that cannot prove termination is reported as unknown. A hard deadline includes setup. The activation budget counts actual dispatch attempts, including redelivery. Neither measure is a token or billing limit.

## Managed and attached data

Media owns one SQLite connection per Run. With no directory the store is in memory. A private directory enables review of media.sqlite and the redacted record.json. The database contains private user data, including receipts. Protect the directory and never treat it as a public trace. Each named stream separates topics. The default history retains 256 changes per topic, with at most 16 changes and 64 KiB per returned page.

A synchronous managed transaction scopes KV operations and at most one append to the selected topic. The wrapper checks the operation manifest and current authority. It stores state, change, receipt and any matching open-phase terminal marker in one transaction. The writer checks authority again immediately before commit. Publication to the scheduler follows commit. Reusing the same operation returns its receipt. A failure before commit rolls back every part. Custom writes without an append change private state only. Managed handlers must avoid external I/O and callbacks. A policy that wants one winner can implement its claim inside this transaction.

An attached endpoint is externally owned. Discovery registers its connection for cleanup, including failed validation. A durable pending entry precedes a remote invocation. A returned write is unverified. A lost reply is unknown. Neither can acquire ordered delivery, local transaction or commit fencing guarantees through configuration flags alone. Closing an external connection cannot establish the fate of an in-flight remote write. An unresolved operation remains visible separately from resource release.

## Closing and review

The first accepted terminal decision closes admission. The Run may complete via a configured committed change or controller result, be cancelled by the operator, expire, or fail. Closing aborts controls and subscriptions and requests per-member shutdown. Each allocation is registered before contact with the Provider. A late allocation cannot start business work. The provider must bind find to the original identity and deployment. Multiple candidates remain pending. Stop confirmation precedes required snapshot publication. Retry uses the same snapshot and publication identity. Only then may a lease be released. An attached Medium is disconnected without deleting the remote store.

The default aggregate close wait is two seconds. A timeout reports pending resources. An operator can use a fresh reconcile ID to retry unresolved steps on the live host. Applications must inspect execution, artifacts, resources, unresolved and evidence independently of outcome. After a host exit reopenForReview opens read-only persisted receipts and reports. A committed terminal marker can survive loss of the final summary. In its absence interrupted work is reported conservatively with partial evidence. A fresh process does not reattach a worker, rerun a Program, or delete a remote resource. Live takeover, real process isolation and shared provider budgets remain separate milestones.

## Evidence and falsification

Snapshot and watch share a source-specific cursor. The live window defaults to 1,024 facts. Slow observers receive GAP independently of business cursors. The recorder retains up to 65,536 facts with explicit coverage metadata. Typed structural projections omit business text, proofs, private paths and raw request IDs. Public identifiers, topic names, operation names, versions and digests must be safe for the target audience. The reader checks source coverage and explicit causal links, including actual reads, grant versions, repeated effects, overlap, admission limits and the terminal decision. A detected violation overrides an incomplete history. A gap yields inconclusive unless an error can be proved. Consistency cannot attest to a dishonest provider or the quality of the result.

Run `npm run test:focus -- 'test/m1/*.test.ts'` from the checkout. The package test compiles the authored examples and required type errors against an extracted release archive. It exercises two actual deployment configurations using in-process scripts. The independent probes are organized by the M1 acceptance IDs.

| IDs | Test location | Independent evidence |
| --- | --- | --- |
| P01–P08 | [Program](../../test/m1/program.test.ts), [boundary cases](../../test/m1/boundaries.test.ts) | Setup and driver counters, returned handles, explicit barriers, operator decisions |
| W01–W15 | [Wake](../../test/m1/wake.test.ts) | Timed and paused notifications, actual dispatch sequence, read pages, release order |
| A01–A09 | [Authority](../../test/m1/authority.test.ts), [commit fence](../../test/m1/media.test.ts) | Raw JSON, provider inventories, raced grants, actual writes |
| M01–M06 | [Medium](../../test/m1/media.test.ts) | SQL rows, forced subprocess exit, rollback, remote request count |
| R01–R06 | [Resources](../../test/m1/resources.test.ts) | Provider inventory, dispatch records, artifact snapshots, failed release and retry |
| E01–E06 | [Evidence](../../test/m1/evidence.test.ts), [package](../../test/m1/package.test.ts) | Offline child process, damaged archives, strict installed declarations and compiled examples |
