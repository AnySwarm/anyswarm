# 30. Swarm Program execution

The [author guide](../en/swarm-program.md), [Chinese guide](../zh/swarm-program.md) and [two-member example](../../examples/swarm-program/index.ts) use the same public package as the tests. M1 covers one active Node.js host. All scripts, deployment configuration, adapters and Program callbacks in that process are trusted code. An untrusted tool client gets only a host-selected Agent port when its transport enforces that boundary. The in-process fixtures cannot isolate arbitrary JavaScript, guarantee CPU preemption, or constrain an external shell.

## Entrypoints and boundaries

| Import | Principal | Responsibility |
| --- | --- | --- |
| `@anyswarm/core/build` | Program author | Define a typed setup and optional controller. This entry imports no runtime. |
| `@anyswarm/core/run` | Deployment and operator | Create a Host, plan, start, supply explicitly permitted input, export, stop and review. Give observers only the frozen `readOnly(handle)` projection. |
| `@anyswarm/core/analysis` | Offline reader | Decode recorded facts and check the recorded invariants. The module uses no host or adapter imports. |
| `@anyswarm/core/adapters` | Trusted implementer | Integrate Provider, Executor, Medium and ArtifactSink. Includes local scripts and an explicit JSON tool allowlist. |
| `@anyswarm/core/sessions` | Trusted deployment | Combine an [execution environment](35-execution-environments.md) with a [native session and tool projection](32-sessions.md). |

The package root exposes four functions, `defineSwarm`, `createHost`, `readOnly` and `openRecord`. [Deployment and migration](31-program-cutover.md) covers the CLI, operator controls, live preparation and cleanup limits, optional adapters and the package boundary.

To migrate, split application initialization from continuing policy. Replace application-owned polling and forwarding with named mounts, explicitly versioned topic grants and subscriptions. Register each Profile with a Provider and Executor. Give existing remote services an attached adapter only when their inability to participate in a local transaction is acceptable. Rebuild analysis consumers against a versioned Run record. The [additional patterns](../../examples/swarm-program/patterns.ts) show independent consumers, delegated agents and custom transactions.

## Establishing the Run

The caller chooses finite integer limits per Run. Zero is permitted for subscriptions and redeliveries. Unsupported values are rejected before admission. Plan checks the supplied limits without executing setup. Profile discovery, capability checks and binding validation occur during actual assembly. The caller supplies a trusted program version for deployments where different closures share function text. A start identity uses its host namespace and request ID. Within a host the fingerprint includes program identity, input and limits. A repeated start retrieves the same handle. Reusing that ID for a different fingerprint conflicts. A private on-disk Run directory, when enabled, is created exclusively and cannot start a second execution.

Plan, the Run snapshot and the export use the same eight requested limits plus the cleanup budget, retention, scan period and page bounds. Extra input fields are excluded. The default public Program version is a fingerprint of its name and callback sources. Set a safe explicit version for captured configuration. The start fingerprint includes both the implementation and the version. The exported capability list is the union of recorded checks. Inspect each `agent.ready` for the requirements actually checked at admission and each `medium.mounted` for ownership and offered operations. An empty requirement list proves no isolation property.

The supervisor registers the handle before invoking setup. Setup can build the graph and queue initial activations while dispatch is closed. A rejected setup cancels staged work and starts cleanup. An asynchronous allocation that is still outstanding at the setup barrier prevents opening. A final change selected while preparing is a candidate until setup succeeds. After setup the capability expires. The Run opens, the scheduler starts, and the optional controller can watch and submit authorized commands. A normal controller return ends its policy. An unhandled policy exception closes the Run as failed. With no eligible work the host becomes quiescent until input, a change or the deadline. Disconnecting a watch never stops an activation.

All mutating commands have a request ID. Commands reserves a promise keyed by trusted subject and request ID before executing a handler and compares a fingerprint including action, target and parameters. This also joins concurrent retries. A downstream operation gets a host-generated identity. Each actual Medium invocation receives a separate attempt identity. Lookup is read-only. In-memory command entries and retained Run handles live for the lifetime of the Host. Use a bounded deployment lifetime. The durable review path can recover persisted Medium outcomes, not every in-memory command or the continuation of a JavaScript function.

## Identity and control

The registry creates Run-scoped references with a generation. Service credentials, URLs and host control ports never come from a tool payload. A binding replaces the whole Agent × Medium grant set under an expected version, starting at zero. It intersects the deployment Profile ceiling when supplied. A stale update conflicts, even after revocation. Access is checked on every operation. A fresh authority check at managed commit and before dispatch prevents a queued stale grant from taking effect. Subscription cancellation and read proofs follow that binding version.

Delegate templates have a specific issuer, a Profile marked delegable, named grant presets, an initial-start flag and a cumulative limit. The host reserves the child slot and the Run slot synchronously. A child starts without delegated grants. Its creator can bind only its own child and only permissions still held by the creator. A first start carries no user-supplied message. Dispatch checks the original authority again. Creator retirement or source revocation invalidates derived grants. Independent administrator-managed bindings remain. Creation is charged until absence is proven. Children remain owned by the Run. The deployment must inspect the tools and network privileges of any Profile it marks delegable.

A change to one binding invalidates that version's subscriptions and unused proofs. The scheduler also rechecks a pending child start against every delegated binding version captured at admission. An invalidated start is cancelled even if the child has independent access elsewhere. Command failures carry only the shared error vocabulary and generated operation identity through the JSON bridge. Unexpected driver codes map to a public fallback. A failed command with uncertain execution can be looked up by its original identity.

AgentPort is scoped to a live activation. dispatchTool accepts JSON with method and args and rejects extra caller fields. The transport is responsible for authenticating the connection and choosing the port. In-process code is trusted even when it uses this same API. A driver must report the actual end of execution and cannot rely on a model's statement of completion.

## Scheduling and wakeups

The scheduler separates resident membership, queued work, execution permits and total dispatches. An explicit input occupies queue capacity. An automatic reason is an unread interval, with one eligible position per idle member and no allocated input per update. Each Agent has at most one live activation. The member ring rotates on dispatch and each member rotates between its explicit FIFO and pending subscriptions. Immediate completions yield to the event loop after a burst of 64 grants. A blocked or unknown activation retains its permit until positive termination evidence arrives. An interrupt request alone is insufficient.

A Medium commit triggers a refresh. A periodic scan (100 ms by default) and a settlement scan also re-read the durable source. A subscriber starts at the current tail, the beginning or an exclusive cursor for this source and generation. The dispatched window contains references and cursors. Reading returns a contiguous page and one proof scoped to member, activation, subscription and binding. Acknowledging the issued page advances the prefix. A later page requires its own request ID. A turn with no progress consumes the bounded redelivery allowance. Blocked subscriptions stop moving. Truncated history reports a gap and requires explicit recovery. This is at-least-once access under continuing authorization, sufficient retention, available permits, remaining budget and a functioning host. It does not guarantee business progress or exactly-once execution by an external model.

An Executor can notify settlement directly. Otherwise the scheduler polls status at 10 ms while a turn is active, and requests interruption on the configured turn timeout. A trusted executor that cannot prove termination is reported as unknown. A hard deadline includes setup. The activation budget counts actual dispatch attempts, including redelivery. Neither measure is a token or billing limit.

## Managed and attached data

Media owns one SQLite connection per Run. With no directory the store is in memory. A private directory enables review of media.sqlite and the redacted record.json. The database contains private user data, including receipts. Protect the directory and never treat it as a public trace. Each named stream separates topics. The default history retains 256 changes per topic, with at most 16 changes and 64 KiB per returned page.

Each local Media connection prepares the fixed SQL for cursor reads, page reads, receipts, changes and key/value operations on first use. These synchronous statements are reused across agents on that connection. Each call binds every argument again. Only the choice between operation and request lookup changes the query text. Neither caller identity, access decisions nor result rows are cached by the statement map. Closing the Media clears the map. Late resource reconciliation can open a separate connection and never borrows these statements. The [reuse test](../../test/cutover/statement-reuse.test.ts) alternates readers and topics, denies a revoked retry, closes one database and repeats the same request IDs on another.

A synchronous managed transaction scopes KV operations and at most one append to the selected topic. The wrapper checks the operation manifest and current authority. It stores state, change, receipt and any matching open-phase terminal marker in one transaction. The writer checks authority again immediately before commit. Publication to the scheduler follows commit. Reusing the same operation returns its receipt. A failure before commit rolls back every part. Custom writes without an append change private state only. Managed handlers must avoid external I/O and callbacks. A policy that wants one winner can implement its claim inside this transaction.

An attached endpoint is externally owned. Discovery registers its connection for cleanup, including failed validation. After checking for an existing receipt, the Host calls the optional synchronous `AttachedMedium.validate` hook on a fresh command. This hook must have no external effects. A local rejection such as `FULL` produces a rejected live command receipt without inserting a pending write. The Host rechecks authority after validation. A durable pending entry precedes a remote invocation. A returned write is unverified. A lost reply or a grant change during the remote write leaves the operation unknown. The host withholds the reply and retains the pending receipt. Neither can acquire ordered delivery, local transaction or commit fencing guarantees through configuration flags alone. Closing an external connection cannot establish the fate of an in-flight remote write. An unresolved operation remains visible separately from resource release.

### Private journal

The [generated schema](11-storage-reference.md#swarm-program-journal) comes from the SQL executed at initialization. On-disk Runs use a private directory per Run ID. SQLite uses full synchronous writes. Only the host writes these tables.

| Table | Identity and lifecycle |
| --- | --- |
| `media_identity` | Singleton row for the Run ID. A review rechecks it every time the database is opened. |
| `program_allocations` | In an on-disk Run the original operation reserves an Agent and generation before the Provider call. A validated response or unique lookup fills provider, deployment and resource key. Only confirmed release or confirmed absence sets the release flag. Late completion can reopen the journal after checking its Run ID. Lease coordinates stay private. |
| `media_values` | JSON values addressed by source and key. The source identifies Run, Medium, generation and topic. |
| `media_changes` | Each source has ordered positions with a stable change ID and private JSON body. Appending trims only the oldest changes. A cursor encodes the source and exclusive position. |
| `media_receipts` | Subject, generation and request ID form the primary key. The operation ID is unique. A fingerprint binds target, operation and input. A null response represents a remote call without a confirmed reply. Receipt retention is independent of change trimming. Lookup projects status, target, effect, receipt identity and version when known. It never returns the stored body. |
| `media_terminal` | A single first-writer decision holds the outcome and an optional selected change reference. An open-phase match writes it inside the Medium transaction. Setup retains the first candidate in memory and records it only after successful validation. Setup failure, expiry, operator cancellation and controller completion record their own outcome before cleanup. Arbitrary controller results stay out of the journal. |

A request first checks the scoped command registry. Concurrent identical submissions share one promise. A managed operation verifies its fingerprint against any prior receipt before invoking a synchronous handler. A new transaction begins with an immediate SQLite write lock. State, ordered changes, trimming, receipt and any terminal marker roll back together on failure, including an unsuccessful final authority check. On successful commit the scheduler is notified. Closing the connection preserves only receipt metadata in the live host. The private on-disk tables remain available for read-only lookup.

## Closing and review

The first accepted terminal decision closes admission. The Run may complete via a configured committed change or controller result, be cancelled by the operator, expire, or fail. Closing aborts controls and subscriptions and requests per-member shutdown. Each allocation is registered before contact with the Provider. A late allocation cannot start business work. The provider must bind find to the original identity and deployment. Multiple candidates remain pending. Stop confirmation precedes required snapshot publication. Retry uses the same snapshot and publication identity. Only then may a lease be released. An attached Medium is disconnected without deleting the remote store.

The default aggregate close wait is two seconds. A timeout reports pending resources. An operator can use a fresh reconcile ID to retry unresolved steps on the live host. Applications must inspect execution, artifacts, resources, unresolved and evidence independently of outcome. After a host exit reopenForReview opens read-only persisted receipts and reports. The host replaces the redacted archive by renaming a temporary file. Review rejects conflicting Run identities, outcomes or selected change IDs. If the archive is absent, review uses the journal decision and lists unresolved allocations and unanswered remote operations. Missing decisions yield a failed, interrupted Run. In either case execution stays unknown, resources pending and evidence partial. A missing archive cannot be exported. A retained archive with a missing summary can still reconstruct observed activation counts and cumulative usage from ordered facts. A fresh process does not reattach a worker, rerun a Program, or delete a remote resource. Live takeover, real process isolation and shared provider budgets remain separate milestones.

## Evidence and falsification

Snapshot and watch share a source-specific cursor. The live window defaults to 1,024 facts. Slow observers receive GAP independently of business cursors. The recorder retains up to 65,536 facts with explicit coverage metadata. Typed structural projections omit business text, proofs, private paths and raw request IDs. Public identifiers, topic names, operation names, versions and digests must be safe for the target audience. The offline reader checks the version 1 envelope, observation epoch, program version, capability and blind-spot lists, all eight safety limits, fact identities, cursors, timestamps, causal references and the report. A complete report includes the Run ID, outcome, projected result (possibly null), execution, resources, artifacts, evidence, unresolved IDs and usage with the activation count. Missing or invalid fields leave an evidence gap even if the report claims complete coverage. A missing summary can still be inspected. Conflicting Run identities are rejected when opening the record. The reader checks source coverage and explicit causal links, including actual reads, grant versions, repeated effects, overlap, admission limits and the terminal decision. A detected violation overrides an incomplete history. A gap yields inconclusive unless an error can be proved. Consistency cannot attest to a dishonest provider or the quality of the result.

For a change-driven handoff, follow the committed change to eligibility, dispatch, the actual page read, a subsequent commit, the closing decision and the closed event. The reader checks these references by identity as well as counting edges. A replaced parent can leave the edge count unchanged. A missing release or stop is a gap. A pending resource reported released without a subsequent release fact is a contradiction. Later reconciliation may supply that fact. References establish execution order and observed reads without proving how the script used the data.

Use `npm run build && npm run test:program` from the checkout. The [M1 test project](../../test/m1/tsconfig.json) extends the strict SDK configuration and typechecks the tests and their imports before execution. The [contract runner](../../.github/test-program.mjs) requires passing test events for all 50 IDs. The [CI workflow](../../.github/workflows/ci.yml) verifies the same packed SDK in this job and the Node installation matrix. Export checks cover the four Program subpaths and their actual load graphs. The package test compiles the authored examples and required type errors against an extracted release archive. It exercises two actual deployment configurations using in-process scripts. The independent probes are organized by the M1 acceptance IDs.

| IDs | Test location | Independent evidence |
| --- | --- | --- |
| P01–P08 | [Program](../../test/m1/program.test.ts), [boundary cases](../../test/m1/boundaries.test.ts) | Setup and driver counters, returned handles, explicit barriers, operator decisions |
| W01–W15 | [Wake](../../test/m1/wake.test.ts) | Timed and paused notifications, actual dispatch sequence, read pages, release order |
| A01–A09 | [Authority](../../test/m1/authority.test.ts), [commit fence](../../test/m1/media.test.ts) | Raw JSON, provider inventories, raced grants, actual writes |
| M01–M06 | [Medium](../../test/m1/media.test.ts) | SQL rows, forced subprocess exit, rollback, remote request count |
| R01–R06 | [Resources](../../test/m1/resources.test.ts) | Provider inventory, dispatch records, artifact snapshots, failed release and retry |
| E01–E06 | [Evidence](../../test/m1/evidence.test.ts), [package](../../test/m1/package.test.ts) | Offline child process, damaged archives, strict installed declarations and compiled examples |

### Matched fault control

[The comparison test](../../test/m1/comparison.test.ts) runs a single input, reader, permit and output with the same SQLite store design and trusted executor. The first attempt can fail immediately after committing output and before acknowledging consumption. Each arm also runs without the fault.

| Policy | Who schedules a retry | Attempts with fault | Confirmed processing | Output rows |
| --- | --- | ---: | ---: | ---: |
| A, one explicit message | Nobody | 1 | 0 | 1 |
| B, explicit recovery | Controller watches for failure and submits a second input | 2 | 1 | 1 |
| C, subscription | Host redelivers an unacknowledged window | 2 | 1 | 1 |
| C, subscription with observer | Same host mechanism while a controller reads a snapshot | 2 | 1 | 1 |

All arms share grants, receipts and release machinery. This isolates application responsibility for scheduling and rereading. The harness stops the Run after observing settlement or A's single failure. It checks the independent Provider inventory, script concurrency, SQL rows, acknowledgements and reader verdict. Diagnostics include first-attempt timings, database size and export size. Millisecond timestamps can yield zero-length intervals. These samples establish measurement points only. W03 separately checks seven activations for 100 inputs and W12 checks every four-grant window over forty grants.

## M2a Process execution

The deployment pairs `directoryProvider` with `processExecutor` or `codexExecutor` from `@anyswarm/core/process`. Use a canonical private directory on local Linux storage. The root and leased directories must belong to the current user and exclude group and other access. The deployment checks the root's device, inode and birth time before registry access. It rejects symbolic root paths, non-file registries and multiply linked registries.

### Allocation and dispatch order

1. The [lease registry](11-storage-reference.md#program-directory-leases) stores one deployment ID in `leases.sqlite`. A write transaction reserves a random resource key in `creating` for the Run, member ID and generation, keyed to the allocation request. A second transaction creates the directory, records its identity and promotes it to `active`. Registry writes use full synchronization and wait up to 500 ms for the lock. Interrupted creation remains uncertain. Repeating a matching active allocation returns the same lease. A different request conflicts.
2. `find` checks ownership and the original request. A missing or released entry returns an empty list, an unambiguous active or deleting entry returns one lease and unverifiable state returns `unknown`. Callers must check deployment identity before interpreting absence. Only one session may open against an active directory. For each turn the Executor checks the current Agent and activation references, matching Run and session, a free writer slot and an unused activation ID. The registry records the writer before process creation.
3. The host starts `/usr/bin/python3 -I -B` in the leased directory. A private control pipe carries command arguments and environment in a single frame of at most 65,536 bytes. Only a proven spawn failure before a PID exists allows the host to clear the writer itself. The supervisor becomes a subreaper, checks pidfd support and verifies the session and writer before launching the command in its own session. Arbitrary commands receive a default PATH and explicitly supplied environment. The Codex adapter selects only HOME, PATH and CODEX_HOME. See [actual inputs](08-prompts.md#swarm-program-process-inputs).
4. For ordinary commands stdout must contain newline-terminated UTF-8 tool requests with `method` and `args`. The host routes each through the active AgentPort and writes one JSON reply to stdin. Each direction and stderr has its own 1 MiB allowance, configurable up to 16 MiB. The call allowance defaults to 64 and tops out at 1,024. Invalid encoding, incomplete framing or a limit violation aborts the turn. Already committed effects retain their receipts.

### Stop evidence and release

Task exit, an interrupt or EOF on the private pipe starts shutdown. The supervisor uses procfs to enumerate direct children and checks child ownership with pidfd and waitid before signalling. It sends TERM, then KILL after a default 150 ms grace period. Detached descendants are adopted as parents exit. Only after waitpid reports no children can the supervisor clear the matching writer. The host checks the same registry after the supervisor exits. A nonzero exit or cancellation fails the turn once clearance is known.

`interrupt` targets a turn. `stop` also fences future dispatch, waits for the turn and clears the matching session. The default observation budget is 1,500 ms. The advertised `boundedStop` bounds that wait. A timeout or missing proof keeps the outcome unknown. A later stop can recheck an uncertain registry observation. A recovery operator with exclusive ownership can use `stopWriters` to retire the session only after its writer clears. An old session cannot clear a replacement.

Release requires no session or writer and a verified directory stamp. The store moves the lease to `deleting`, drops the lock, rechecks identity and removes the directory recursively. It marks `released` only after confirming absence under lock. Repeating a completed release is safe. A mismatch or failed check retains uncertainty. Save required artifacts before release. Inspect the Provider inventory and OS process table independently of the Run report.

The [process specification](../designs/swarm-program/M2a.md) covers the optional Linux deployment. The public process subpath pairs directory-backed leases with supervised commands. The supervisor holds the child relationship until all descendants have exited. An uncertain writer prevents deletion. This adapter uses trusted local commands and provides no operating-system isolation. The [CI workflow](../../.github/workflows/ci.yml) runs the original M1 gate and the additional stage suites separately against one frozen candidate, and checks the installed command outside the repository. Each versioned suite retains a separate acceptance gate.

## M2b Same-host recovery

### Eligibility and ownership

`createHost({ directory, version, durable: true, profiles })` opts into restart on a private local disk. Keep the original Run reference and deployment version. Change the version when code, configuration, authorization or adapter semantics change. The version is an operator assertion. The host cannot reconstruct captured application state. The default host without this option keeps the M1 review behavior above.

Plan and start reject a Controller in durable mode. Setup fixes the graph. Dynamic delegation, self-subscription, individual stop, operator input, artifact sinks and executors marked `nonRecoverable` such as the Codex CLI cannot participate. Both Provider and Executor must declare process-local lifetimes to dispense with external fencing. Other Providers must expose deployment identity and a way to stop old writers. Trusted commands must tolerate re-execution and use stable business request IDs.

The active owner holds `BEGIN IMMEDIATE` on `owner.sqlite` for the Run lifetime. The lock database needs no application tables. A concurrent owner gets `CONFLICT` immediately. A process exit releases the lock. An owner that cannot confirm shutdown retains the lock until live reconciliation completes or the process exits. Ownership on a network drive or a copied directory is unsupported.

### Checkpoint order

[checkpoints.sqlite](11-storage-reference.md#durable-program-checkpoints) keeps one row. Its JSON image includes format, Run, deployment version, retention, effective limits, absolute deadline, observation epoch, allocations and leases, mounts, bindings, finish rule, schedule, decision and report. Full synchronous writes replace the row and a fingerprint of the serialized value together. These files may contain private inputs. The hash detects damage on trusted storage.

1. Reserve each member's operation, profile and deployment before allocation. Persist its lease before opening the executor. Save the prepared graph and schedule before opening dispatch. A missing schedule after interrupted setup fails the Run and starts cleanup without repeating setup.
2. Each dispatch records the consumed activation and interrupted work before entering the executor. Acknowledging a page saves its contiguous prefix before returning success. Settlement persists counters, queue order and remaining subscription work. A checkpoint failure closes admission.
3. A change selected for completion and its terminal marker share the Medium transaction. The separate checkpoint and final report may lag behind. A later recovery gives the committed marker precedence. Conflicting outcomes fail closed. The original deadline and used activation count survive every attempt.

### What recover does

`host.recover(run, request)` requires the original files and checks Run identity, table inventory, image format, hash, deployment version and retention under the owner lock. A missing file or invalid image prevents resumption. The new owner checks the terminal marker and deadline before restoring work. Under the cleanup budget it verifies each original allocation, deployment, generation and lease. An active nonlocal member needs exactly one matching resource and a positive `stopWriters` receipt. Absence can establish cleanup of a terminal Run. It cannot establish a lease for resumption.

For each attached write, [external_effects](11-storage-reference.md#durable-program-external-effects) records its adapter and operation alongside the pending receipt before sending. A null decision requires status lookup by that adapter, even when a response was cached. Only a matching operation, matching optional target, nonempty receipt reference of at most 256 characters and a confirmed commit or definitive rejection can settle it. A rejection invalidates any cached success. The host never resends a write to resolve uncertainty. A timeout stops further lookups for this pass. Disconnect is attempted even when the time budget has expired. Connection uncertainty remains visible separately.

- **Pending** returns unresolved identities with no dispatch. Retry after evidence becomes available. If the deadline elapsed during probing, a further pass performs terminal cleanup.
- **Terminal** preserves the first decision while reporting cleanup, external effects and evidence independently. A missing or inconsistent archive prevents a claim of complete evidence. No worker is restarted. Read-only review may use the saved operational summary without rewriting the original archive.
- **Resumed** returns a handle and new epoch. Register all leases before remounting and reopening sessions so failures can still trigger cleanup. Restore current grants, member rotation, queued inputs, subscription IDs and acknowledged positions. Interrupted inputs and unacknowledged deliveries consume redelivery budget. Old proofs and observation cursors do not carry over. The live source is scanned for backlog and gaps. A new evidence gap is explicit even on successful recovery. Inspect the handle for remount, open or deadline failures.

The [recovery specification](../designs/swarm-program/M2b.md) defines the opt-in durable subset. The default remains read-only review after a crash. An exclusive same-host owner checks the original deployment and writer state before reactivating a saved autonomous topology. Pending external operations are queried by identity. The new observation epoch explicitly reports a gap.

## M3 Shared model admission

A Program activation may need zero, one or many model requests. To share limits, create one `createModelGateway` instance from `@anyswarm/core/gateway` and supply its executors to the relevant Profiles across Hosts in the same process. The pool has no durable ledger. Its executors declare `nonRecoverable`, so durable Hosts reject them before allocation. A separate pool, direct call or CLI invocation has a separate accounting boundary.

### From activation to provider

1. The deployment supplies fixed routes, each with a model, URL, optional bearer token, usage reservation and optional status resolver. The pool snapshots these fields. Limits are positive safe integers. Per-Run limits cannot exceed the corresponding global limits. The reservation must fit the per-Run budget. The executor receives only its permitted aliases. Omitting the list permits all configured routes. An empty list permits none.
2. On a live activation the trusted script receives a scoped client. A request key combines Run, member ID, generation and caller request ID. A fingerprint binds the alias and canonical body. An identical in-flight call joins the same delivery. A mismatch returns `CONFLICT`. A completed identity returns `RECORDED` and the original operation ID without replaying private content.
3. The pool bounds lifetime operations, global and per-Run queue depth, concurrency and units. A cancelled operation still counts toward `maxOperations`. Ready work rotates among eligible Runs after each grant and remains FIFO within a Run. Runs at their own concurrency cap are skipped. A request with immediate capacity can progress when unrelated queues are full. The monotonic deadline includes queue time. Expiry or cancellation before dispatch removes the item without charging units.
4. Before HTTP dispatch, the pool checks both accounts. Running plus unknown calls must leave a free slot. Charged units plus outstanding reservations and the new reservation must fit both budgets. It acquires both slots and reserves the declared units synchronously. A budget refusal records `rejected` with no send. See [request construction](08-prompts.md#swarm-program-gateway-requests) for the exact model input and transport constraints.

### Accounting and failure paths

| Observation | Ledger update |
| --- | --- |
| Terminal response with a valid nonnegative integer `usage.total_tokens` | `settled` releases the slot, replaces the reservation with the reported charge and wakes eligible waiters. A later business failure does not undo that charge. |
| Terminal response with missing or invalid usage | `unmetered` frees the slot and keeps the reservation. |
| Lost or invalid response, transport failure, timeout or cancellation after dispatch | `unknown` keeps both slot and reservation. Local abort cannot establish whether the provider finished. |
| Valid usage above the reservation or unsafe cumulative arithmetic | Set `breached` and stop further grants. Record representable usage, otherwise retain the unresolved reservation. |
| Verified absence of a previously unknown operation | `notStarted` releases both slot and reservation with zero charge. |

The script returning aborts its request scope. `cancel` targets one operation and `close` closes admission across this pool. Neither waits for business queues. Use `reconcile(operationId)` for uncertain outcomes or missing usage. Concurrent lookups join one bounded status query on the original route with the request timeout. Only a matching completed operation with valid units or explicit unknown usage, or confirmed nonexecution of an unknown operation, can change accounting. Late, mismatched or missing evidence keeps the existing hold. No status query reissues the original model call.

`pool.view.snapshot()` returns copies of global and per-Run totals, peak occupancy, refusals and blind spots. `lookup` gives the latest state for an operation. `changes(after)` returns events after the sequence cursor and counts omitted events outside the default window of 1,024. The events identify Run, Agent and activation. Count distinct operations and dispatches separately from events. A released member can still have an unresolved provider charge. The ledger records declared and reported units and cannot attest to a final invoice.

The [admission specification](../designs/swarm-program/M3.md) covers the optional model gateway shared between Hosts. Bound concurrency, request budgets and evidence apply to traffic submitted to that instance. An unconfirmed provider effect does not return its capacity automatically.

## M4 Fault experiments

`npm run --silent eval:infra` runs four implementations against clean delivery, a lost reply, a failed turn and revocation after reading. Every reader consumes the same inputs in pages of up to 16 and writes one result for each eligible reader and input pair. A advances on delivery. B adds application-managed progress, conditional writes and deduplication. The autonomous Program uses two topics on one Medium. The controlled Program uses two Mediums and a Controller to finish. The test operator stops the autonomous Run after quiescence, so its expected outcome is cancelled even when every result is present.

The independent checker reads committed SQLite rows and matches attempts, actual readers, input IDs, output ownership, activity intervals and resource inventory. A must expose the injected duplicate, first-page loss and post-revocation write. B and both Programs must prevent all three. Withdrawn pairs are counted separately. Pass the saved matrix to `eval:infra -- --verify <file>` to recompute the metrics and check completeness without dispatch. Separate process-cost and integration tests cover directory reuse and a loopback model response. Neither measures a live model.

The [experiment specification](../designs/swarm-program/M4.md) and evaluation CLI compare two application controls and two Program policies under the same fault schedule. Reports describe this workload and cannot establish general model quality or distributed performance.

## M4b Commit notifications

The [notification specification](../designs/swarm-program/M4b.md) covers the post-commit path. The scheduler looks up the Medium ID and topic in nested maps, then checks the full reference including Run and generation before refreshing any reader. Creation and restore add each reader to the index. Explicit stops, retirement and grant invalidation remove it, dropping empty buckets. Checkpoints contain subscriptions, never a second copy of the index. The notification can schedule the existing fair pump. It grants no authority and does not acknowledge consumption. Opening, binding changes, periodic reconciliation and turn settlement retain their full refresh. Dispatch still checks the matching subscription again. The normal commit lookup now visits the matching readers only. Reconciliation, scheduling, binding scans and broadcast to all readers still have linear costs.
