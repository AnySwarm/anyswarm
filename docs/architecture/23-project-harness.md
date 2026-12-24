# Harness entry and lifecycle

The installed `anyswarm --harness` command runs one project. Its task input is a host directory and one nonblank prompt. Bare `anyswarm` prints Quickstart and exits 0. Run configuration can choose resources, services, and limits. [Launch and configuration](07-run-configuration.md) covers host preparation and the editable SDK template.

## Authoring an example

The Host entry owns its `ServiceRegistry` and completes static registration before
calling `createRuntime`. Provider modules export Service definitions and any
business handles needed for independent verification. Adapters for retained
manifests call `serviceFromManifest` inside their provider module. Notes exports
its `service`, `records` and `reads`. Messages retains its manifest/adapter for
its HTTP server and also exports the matching `service`. The Host names each
registration explicitly and gives writer and reader distinct operation grants.
Both examples select CLI mode because their prompts invoke shell commands.
The generic `swarm service invoke` command returns `ServiceReply.result`, while
the retained `swarm notes` and `swarm messages` shortcuts return business data.

Subagents registers `collaboration` and optional `user-interaction` definitions
before Runtime construction. Its Root and child Profiles share the permitted
collaboration operations and explicit CLI mode. TaskPool's Host registers
`task`, `workspace` and `context`, then optional `judge`, `mission` and
`mathlib-search`. Publication Service composition and legacy manifest conversion
stay in its provider modules. The Host chooses the researcher's grants from the
enabled operations and coordination permissions before creating the Runtime.
Profile configuration modules resolve one Worker image for the selected executor
and reuse it across the Run's roles. Scheduling still validates Service results,
exported files and the original close receipt before accepting the Run.

Public installation instructions first install the published SDK or an explicitly
selected, checksum-verified source archive. Editable collaboration starts with
`eject parallel-swarm`, `eject subagents` or `eject first-harness` when the package
contains those manifests; these are new after 0.5.2. Each export contains its own
complete configuration and collaboration sources, an application-author
`AGENTS.md`, and a bound local SDK archive. Parallel Swarm does not import a
sibling example's configuration or require its compiler files. Each normal
Harness consumes complete `context.configuration` or loads its local default
through `projectConfiguration`. The older copy/build route remains supported.
An edited repository example must use a package built from the same source
revision. Matching package version numbers alone cannot establish that pairing.

Each of the five mechanism directories contains a `package.json`, `tsconfig.json`
and `project.ts`. `npm run build` emits `dist/project.js` in that directory.
`npm run start -- --cwd <project> --prompt <text>` passes it to the installed
CLI. An absolute `--harness` path selects the editable module from any working
directory. Built-in aliases use the copies compiled into the installed package. The SDK ships source directories with their standalone build scripts. The root build keeps package and TypeScript configuration out of compiled example directories at every depth so bundled imports of `@anyswarm/core` resolve inside the SDK package scope. It copies non-TypeScript runtime resources, such as the Agent Control script, beside the compiled code.
The examples' Services and scheduling code import the package root or local
modules. TaskPool chooses its Workspace revision after the initial capture.
PeerMesh and Lead–Worker initialize their team repositories from a shared SDK
Git/FileTree helper, then own branch coordination and delivery. The shared
Git import validates relative paths, reserved Git metadata, file/directory
collisions and executable modes before writing a staging file. It writes each
blob without Git filters, constructs a temporary index, commits the fixed tree
and removes staging on success or failure. The owning Harness records any
foreign or uncertain delivery state.

A module default-exports a `Harness` and receives `HarnessContext` when its Run starts. It can use zero or more Core Runtimes. Each `runtime.id` identifies that Runtime and its resource evidence. The Session `runId` identifies the enclosing Run. Use `projectConfiguration` to validate Sandbox, model and image configuration with a module-specific default. Use `ProjectPreflightError` to record a failure before allocation. `runInput` reserves an idle Agent for one exclusive turn and waits for both its admission and settlement. The Harness remains responsible for owning its external resources and verifying its business results. [SDK reference](../en/reference/api.md)

The definition declares `inputDescriptor`, the optional lifetime and question support. `ProjectHarness`, `ProjectHarnessContext` and `ProjectHarnessResult` are deprecated aliases for `Harness`, `HarnessContext` and the author return type. `inputDescription` is a deprecated fallback when an input descriptor is absent. Existing package callers can keep these names while updating their code. Compatibility aliases remain until a future announced major contract revision.

`context.runWithRuntime` runs a Harness-owned factory and work callback, calls its close and includes the original receipt in the Session report. It uses the same close evidence as standalone `runWithReport`. `projectResult` delegates to the same projection for legacy callers. `observeProjectRuntime` is a compatibility convenience for projecting business state and reading original receipts. If the observer is registered without a business callback, it leaves the current Harness business status alone. A minimal Harness registers a Runtime through `context.registerAgentControls({ runtime })` and publishes its own business state via `updateStatus`. [Reporting](17-harness-reporting.md)

## Startup and captured source

1. The CLI records the invocation directory. It loads a built-in module, resolves a local `.mjs` or ESM `.js` against the invocation directory, or resolves an installed package at that directory using Node's import conditions. Modules export one default object with a stable `id`, `apiVersion: 1`, `run(context)`, and optional `input: true`. Loading validates this shape before any Run is admitted. Modules manage only their own Runtime and facilities.
2. Foreground mode accepts `--cwd` and `--prompt`. The RPC `run` request supplies these fields. Both resolve relative project paths against the invocation directory and default an omitted directory to it. A successful admission allocates a UUID and enters `starting`. Startup resolves the project root, reserves a private output directory and saves the original prompt to `initial-prompt.txt`. It loads the optional default-export config module and captures the project before invoking the Harness. An explicitly configured output location inside the project excludes the current Run directory.
3. Git selection uses existing stage-zero tracked files and unignored untracked files from the selected subtree. For a non-Git input the host walks ordinary files, including hidden files. On Linux both paths anchor child operations to open directory handles using `/proc/self/fd`. On macOS the host canonicalizes the roots, retains the inspected directory handles and identities, and rechecks the parent before each path operation. A bounded directory reader inherits the inspected descriptor and changes its working directory by descriptor before enumerating byte names, anchoring the stream to the same directory. Each file or directory open uses Darwin's `O_NOFOLLOW_ANY` to refuse symlinks in every component in the kernel. The opened identity must match the pre-open inspection; after reading, the handle and visible entry must still match it. A failed check discards the private staged input, not a partial Run. Git metadata is excluded. The host fails with an affected path when it detects symlinks, multiply linked files, special files, Git submodules, an unmaterialized LFS pointer, invalid paths or file races. Empty directories have no FileTree entry. Limits are 2 MiB per file, 16 MiB per tree, 10,000 files, 128 path segments and a 30-second capture window. The non-Git walk also bounds enumeration to 50,000 directory entries, including empty directories. Binary bytes use base64 and owner execute maps to mode 0755, with ordinary files mapped to 0644. The complete SHA-256 file digest includes normalized paths, modes and content. The host saves `initial-files.json` under the private Run directory before calling the Harness. It lists each selected path, mode, byte count and SHA-256, and the result records its location. Startup can fail if the tree changes during capture and the directory walk provides no simultaneous snapshot across separate files.
4. The Harness receives `input.cwd`, `input.prompt`, `initial.files` and its digest and selection summary, the resolved configuration, Run ID, output directory, stop signal, and callbacks. Core installs supplied files before starting each executor in `/workspace/project`. Subsequent member creation uses the captured tree or an explicitly chosen business revision. A Harness can call `captureProject(signal?)` to read a later project revision. Code uses this to reconcile each turn with the live files before authorized writeback. See [Code](26-code.md) for its application policy.

## HarnessSession admission and lifetime

The standard output root is `${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs`, shared with the Trace command through `src/trace-viewer/run-root.mjs`. A nonempty explicit `outputRoot` (CLI `--output-dir`) resolves against the launch directory and takes precedence. The Session reserves `<root>/<runId>/` and saves `project-run.json` there. If the default state location cannot be used or is inside the captured workspace, preparation can choose a private temporary root; the final report path and terminal replay command identify that actual location. Direct `createRuntime()` has a separate required `outputDir` and writes its Runtime directory below it. A report-only Harness can be replayed even when no Runtime was created; the Viewer discovery and association rules are described in [Trace Viewer](06-observability-experiments.md).

`createHarnessSession(definition, options)` runs one `Harness.run(context)`. It resolves configuration from an object or a config module, captures the project at `start`, and assigns a Run ID. It exposes `describe`, `start`, `input`, `respond`, `getState`, `onEvent`, `agents`, `stop`, and `completion` from the package root. Construction allocates no Sandbox. The default `task` lifetime finishes according to the Harness's existing business policy. Subagents additionally supports `interactive`, where Root can settle repeatedly while the Run remains open. The configured work deadline still applies.

A mutation carries one `requestId`. The Session stores the operation and normalized arguments under that ID before dispatch. A repeat reads the saved receipt or joins the in-flight operation. Changing operation, target or arguments conflicts. Session callbacks receive both the external `requestId` and a bounded `operationId` derived from the Run ID, operation and original request ID. Native dispatch and receipt lookup reuse the same operation ID. Business controllers retain their own child, Task execution and batch identities. A bounded wait may report unknown while the original request is pending. A late receipt or a registered read-only reconciliation can update it. Admission keeps up to 4,096 ordinary mutation identities for the lifetime of the process. Ordinary input queues up to 64 entries and 256 KiB by default. The callback can capture a business binding when input is admitted and recheck it during dispatch. Handlers have a 10-second default observation deadline. A conditional or unknown child receipt stays visible in the input result.

`stop` seals the Session, fences new Runtime admission and invokes registered business dispatch fences. The Run signal cancels pending callbacks and questions. Work already executing is settled by the owning Harness, which runs its original export and cleanup. The public stop receipt acknowledges admission. `completion` is available after start and includes the separately observed business result, artifacts, export, cleanup, report save and outstanding operations. A pre-start stop seals the handle without allocating a Run. Stop and responses to registered questions have reserved admission when ordinary work exhausts its capacity.

The Session owns the only input handler and captures operation identities before dispatch. The preparation and storage code owns project capture, the Run directory and the stop deadline. Normal return, exceptions, preflight failure, stop and timeout all use the same terminal path. That path seals new Session mutations and questions before cancelling unresolved questions and capturing the operation dispositions. Callbacks released by cancellation cannot admit new work while the report is being saved. Original mutation receipts can still be reconciled. Late evidence does not change the final record.

The Host writes `project-run.json` atomically with private permissions. The report retains the full JSON result and sanitizes known credentials in business evidence and terminal failure messages before saving. `completion`, the final event, the final RPC record and piped one-shot output share a result of at most 256 KiB. A large result marks `snapshotTruncated` and preserves the outcome, export and cleanup statuses, save status and a report path when saving succeeded. A save failure omits the report path. If its stop deadline expires before the Harness confirms cleanup, it reports pending resources. Required export failure can retain the Sandbox and its Slot. Exit 0 requires completed business and confirmed required export, cleanup and report save. Exit 1 records cancellation, business failure or unresolved results. Launch validation uses exit 2, SIGINT uses 130, and SIGTERM uses 143. RPC EOF or input failure and an output failure enter the same stop path.

## One-shot terminal output

The CLI loads and validates the selected module, then constructs a HarnessSession.
For a module with a workspace resolver, the CLI resolves any explicit trusted
configuration early to choose the default workspace and allow time for configured
cleanup. Explicit `--cwd` wins. The early load uses the same configuration validation and stable error messages as admission. A rejected configuration or resolver exits before the Session starts and before any Run directory is created. Other configuration loads occur during admission.
RPC takes its workspace from the client's run request.

With terminal stdout, the CLI prints the Harness name and a copyable Trace
command for the selected or default state directory before admission. It
subscribes before starting the Session and writes compact phase transitions,
Agent startup, Sandbox readiness when an Agent reaches idle or running, turn
settlement, Agent closure and Service lifecycle changes. Static Service names
come from Session observation handles when the Harness reaches running. Progress
uses only the redacted Session projection and escapes terminal control characters.
Arbitrary business events, messages, and question contents stay out of progress.
On completion it prints the outcome and one `Result` block. That block uses a
string `result.business` or `result.business.output` when present, otherwise the
result string or formatted JSON, including an explicit `null`. It preserves
newlines and tabs, normalizes CRLF, and escapes other Unicode control and format
characters so recorded output cannot execute terminal controls. The block is
limited to 64 KiB of UTF-8 at a character boundary. A truncation notice points to
the complete saved report only when saving succeeded; a failed save is reported
as unavailable. The finish guard prevents duplicate final blocks. Completion
also prints separately observed export and cleanup statuses,
up to five artifact paths, the saved report path when available, and a Trace
command for the actual Run root. The final path accounts for the Host's fallback
when the default state directory cannot be used. Trace is started explicitly in
a separate process and can read records as they are written.

Piped stdout keeps the single machine-readable result. Both one-shot modes wait
for Session completion and final stdout flush before returning the exit status.
Output failure enters the existing cleanup path. Lifecycle observation has the
same bounded subscription semantics as other Session observers.

## Agent controls and live state

The Session subscribes once per registered Runtime before spawn. Agent, Runtime and management changes trigger a membership refresh. Other Runtime events publish in arrival order and can update the live message view without reading membership. Business state refreshes through domain callbacks, including Board, Task, and batch changes. The Harness can extend the registration with explicit control handlers, field and delivery allowances, and a synchronous dispatch fence. Before each operation, the Session refreshes membership and checks the target, current executor capability and Agent state. Failure to refresh the selected target rejects the dispatch. The default query handlers use the actual Runtime Session. Declared configure and abortRetry can use default dispatch. Scheduler-sensitive operations require the Harness policy handler. Descriptions and dispatch use the attestation held by the backend for that Agent. A running Worker without Session attestation exposes its existing text path where the Harness allows it and reports native Session operations as unsupported. Control is narrowed to the Harness's admitted fields and input semantics. Read-only state, statistics and messages use the live Runtime session query. Closed native state is reported as unavailable while the Run view can keep the last observed Agent and cleanup evidence.

Subagents exposes owner text steering, interrupt and stop for every member of
the active tree. Root also supports structured context, configure, manual compact,
retry cancellation and clear queue. Root dispatch rejects new work while compact
reserves its dispatch window. An interrupt cancels the target's wait and fences
old dispatches and automatic mailbox delivery. Native queue dispositions identify
discarded input hashes. The controller restores their original messages without
reinstating unrelated deliveries. Explicit accepted input resumes the still-live
target. A stop keeps that target fenced. Each confirmed intervention, or accepted
steer, schedules a notice for the direct parent through the collaboration mailbox.
An active parent can receive it during its turn. An idle parent's next admitted
input carries pending notices. Accepted work for unrelated members continues.

Each built-in applies its own scheduling policy before calling Core. TaskPool
holds the target Worker's native and scheduled continuations while preserving
the active Execution lease during interruption. A confirmed stop releases the
Task and the slot through TaskPool finalization. A failure after the native stop
leaves Harness effects pending until the Task and slot have closed. PeerMesh
limits an in-flight router dispatch to conditional steering, cancels the target
router wait on interruption, and fences its deadline and event source on stop.
Explicit input can resume an interrupted peer. Notes and Messages fence the
selected member at handoffs and cancel only its active input, so a late turn
cannot advance its old stage. [Substrate](19-substrate-harness.md) and
[Lead–Worker](20-lead-worker-harness.md) handle their own round or stage guards
and preserve surviving peers, Workers and Board ownership. Whole Run stop invokes
the owning Harness's cleanup path.

The Session projects lifecycle, capabilities, Agent identities, business state, questions and bounded output. Business sources refresh independently of Agent state. Message deltas use message identity, and terminal content replaces that message’s live view. Individual business and Agent previews default to 32 KiB, and the output view retains up to eight messages and 64 KiB in total. The overall snapshot defaults to 256 KiB and includes UTF-8 encoding and JSON structure. It keeps every pending question, then includes terminal evidence and any display fields that fit. The nested result omits the duplicate question list. Get the complete terminal details from the saved report.

`onEvent(handler, { initialSnapshot: true, onError })` emits the current snapshot before later events. SDK and RPC subscribers each have one callback in flight and up to 128 queued events totaling at most 1 MiB. Both surfaces allow 64 subscriptions. Overflow detaches the affected subscription and reports `OBSERVATION_OVERFLOW` through `onError` outside the event queue. The caller can subscribe again with a fresh snapshot. Sync throws and rejected callback promises remain isolated. Unsubscribing releases queued events and cancels an outstanding RPC snapshot request. An already running async callback can finish on its own.

### Service observation from the host

Register an owned Runtime through `context.registerAgentControls({ runtime, ... })` or `observeProjectRuntime` to include its Services in `session.services.list()`. Each descriptor includes the Runtime ID so two Runtimes may register the same Service name. `session.services.read(runtimeId, name)` resolves that exact owned Runtime and delegates to the Runtime's bounded [live Service read](15-core-runtime.md#live-service-state). The Session checks ownership again after the read and withholds samples on unregister, Run stop or finalization. A Client receives the same descriptors and receipts through JSONL `service.list` and `service.read`. These are queries and can run while input, questions and member controls proceed. Service samples do not enter the ordinary status/event snapshot and are never persisted by this read path.

## Questions

Harness authors can call `context.askUser` for text, choice or confirmation. Questions bind a stable question and request ID to a source and cancellation signal. For a Service the source comes from the authenticated caller and Service invocation, and authorization is checked again before accepting an answer and before the Service resumes. Subagents conditionally exposes the `user-interaction ask` Service to its Profiles when the client has enabled questions. The request schema accepts the question text. The service reply contains the answer. A question and its source exist in the projection before any event is emitted. A response specifies `questionId`; competing answers, timeout, loss of authorization and stop resolve to a single terminal state. Question stop and source cancellation prevent old work from consuming a late answer.

Clients enable the answer channel with `clientCapabilities.questions`, or with `--interaction questions` in CLI RPC mode. It defaults to false and is independent of lifetime. A Run allows up to 64 question identities by default, with an aggregate budget limited by 256 KiB and one third of the snapshot budget. It reserves space for the question identity, source, timestamps, options, terminal fields and largest legal answer before admission. A confirm reserves a boolean, a choice reserves its longest declared option ID, and a text question exposes `maxAnswerBytes` (16 KiB of JSON-encoded string, including quotes). The Session rechecks the source and authorization after asynchronous target lookup and checks for abort again after installing the listener. The default timeout is 60 seconds and the maximum is one hour. The final report retains the question dispositions. Without an answer channel the SDK reports unsupported before publishing a question.

## JSONL RPC

An application can call SDK `runProjectRpc(session, input, write, launchDirectory, initialInput?, options?)` to serve the same wire protocol over a caller-owned stream. The default transport owns its foreground Run and closes it on loss of input. `detachOnDisconnect: true` releases that client subscription on EOF or error and leaves the Session running. Explicit stop remains available, and the client can receive the final result while attached. The host application owns authentication, transport permissions and shutdown.

The project RPC server consumes the same Session as the process-local SDK. It reads strict UTF-8 lines separated by LF, with a command bound of 64 KiB. The wire record has `id`, `operation`, optional `input` and an optional mutation `requestId`. Existing clients use `id` as the mutation identity. Typed clients can choose a fresh transport ID while reusing the business request ID after an uncertain reply. `run`, `status`, `input` and `stop` retain their operation names. `describe`, `answer` and the fixed `agent.*` operations delegate to the corresponding Session methods. Status queries capture and write the current state synchronously. Other queries share an in-flight reply for matching IDs, reject changed arguments while that ID is pending, and release one of the 128 slots when the reply arrives or after 30 seconds. A reused read ID after release starts a fresh query. Answer, stop and mutation replay use independent admission. Dependencies, queues and mutation reconciliation belong to HarnessSession.

The server writes `ready` with v1, Harness identity, descriptor and initial state, then writes separate reply, error, event and result records. A fresh status reply is queued synchronously with its captured state. `HarnessRpcClient` installs its read side before sending requests, correlates replies by ID, and gives a new subscriber that status snapshot before subsequent events. It exposes `ready` and the same methods as a direct Session. Its transport declaration describes the pipe and event methods it uses, so other package-root SDK consumers can still typecheck with a standard-library-only configuration. Before `ready`, an error without a request ID is a terminal launch failure: it rejects readiness and waiting calls with the Host code, preserving bounded public messages for recognized module, configuration, Session and request errors. Unicode control and format characters (`Cc`/`Cf`), including line breaks and bidirectional controls, are escaped; arbitrary exception stacks/details and messages from unknown codes are not copied. A later EOF cannot replace that launch failure with `RPC_DISCONNECTED`. After readiness, unrelated reply/error IDs retain their existing ignore behavior. Transport disconnect rejects any unresolved final result. The caller manages its streams and subprocess. Unsubscribing leaves the Run open.

The CLI flushes one output record at a time, with a five-second deadline per write. A new state event can replace the last unsent state event. Replies, errors, questions, operation changes, business events and the terminal result keep their place in the same queue. Queued data can total 1 MiB, with a single queued record allowed up to 8 MiB for a large reply or result. A full queue, oversized record or failing pipe stops the foreground Run with `output-failed`, discards unsent records and lets Run cleanup and reporting finish.

Foreground task invocations print one final result and do not accept questions
or interactive lifetimes. Use an explicit SDK client or `--mode rpc` for those
capabilities; the RPC entry requires a `run` command. First Harness defaults to
its preset channel and only asks when the client declares question support.
Its advanced `session.ts` demonstrates both direct SDK and JSONL question clients.
The legacy `run-harness` TaskPool and PeerMesh frontends translate their input
arguments to the same business handlers, retaining the inner request ID on that
wire. Their old PeerMesh kickoff, wait, and project EOF exception keep their
existing behavior. Harness RPC stops on EOF and supports one Run per process.

## Built-in owners and handoffs

| Name | Initial dispatch and subsequent work | Evidence and close |
| --- | --- | --- |
| `subagents` | Root receives the user prompt via its collaboration controller. Interactive Root accepts subsequent turns and retains late child results while interrupted. Later children receive the fixed FileTree before their initial task, including when the executor also forks context. The project entry uses private work directories. | Root output and collection, collaboration snapshot, send receipts and Core cleanup. |
| `taskpool` | Creates private Task/Context stores and a Mission whose goal is the prompt, then seeds Workspace revision 0.1 with the file bytes and Git modes. Each discovery Agent or replacement starts with the fixed read-only tree. Taking a Task uses the selected Workspace revision, verifies its bytes against its manifest and passes its modes with the execution FileTree. The controller activates write access after the handoff. Directed input captures the current Task execution, owner and fence, then rechecks them before dispatch. A rejected delivery reports the observed cause. | Records the initial digest and Workspace revision, Task and Execution transitions and retained Workspace Git identity. An active Execution may merge a fixed saved revision into main. This path uses the existing Git and Task fencing checks. When neither the Mission nor Task requests a checker, the merge reports no checker verdict. Core snapshot modes persist through Save and Apply. Store closure follows confirmed Harness cleanup. |
| `peermesh` | Provisions a run-scoped Gitea repository from a Git commit made with the fixed bytes and modes. Each peer also receives the FileTree at spawn. Its profile explains how to initialize Git metadata in the populated worktree and anchor the branch to the initial commit. The run issue and the kickoff batch use the prompt. An optional directed user batch enters the peer queue, with shared context read when the batch starts. Peers exchange Board material and messages, then request trusted Git merges. | Stops after its configured work window. The host reconciles merge receipts and exports a pinned main archive, retaining pending work when it cannot verify delivery. |
| `substrate` | Supplies identical project files to the fixed pool. Each cycle sends the prompt as the question and the existing search, visit and publication instructions. | Collects peer work and records publications and references. Dedicated FATE commands own frozen fixtures and their verification. |
| `lead-worker` | Both team settings create a Git seed commit and install the captured FileTree in each Lead and Worker Sandbox. Static mode initializes assignments, admits helper work and asks the Lead to integrate after reading helper feedback. Dynamic mode reuses Board-driven turns, scoped management and optional checker deployment. A later member receives the fixed FileTree and the seed commit. The deployed checker uses the bounded `check_project` contract for its caller-provided input. | Board verifies owner, pushed commit, relative path, byte count and SHA-256. Lead submission cites read feedback. The Core collects private Git and files. The Orders fixture retains its dedicated delivery path, checker protocol and oracle. |
| `notes` | Both roles receive the fixed tree. The writer gets the prompt and publishes a task-relevant observation. The reader gets the task and a Run-specific result filename, reads the same note, and uses it while working from the project. | Requires the reader retrieval and the exact note text in its exported artifact. The verified Reader receives another turn in the same Session and copies the report to a second required file. The Host checks that both exported files match byte for byte and contain the published text. |
| `messages` | Both roles receive the fixed tree and prompt. The writer puts a task observation under a fresh service key and request ID. The reader gets it using its assigned request ID and exports the exact result. Both in-process and configured HTTP services share those conditions. | Compares the observed put/get text and exported reader bytes. Runtime close does not stop the injected HTTP service. |

PeerMesh and Lead–Worker create run-specific Git repositories. The retained business state and archive paths are recorded separately from short-lived Agent accounts or tokens. Merge and publication ownership remain with the respective Harness. Leading a board, completing a task turn and writing an archive are separately recorded facts. Independent acceptance is reported as `not-run` when the normal Harness has no domain checker.

For the ordinary TaskPool entry, Workspace reads and publication accept the same project paths as its initial Git tree. TaskPool prepares each host-side Execution tree under its own project subdirectory, with Runtime metadata and Git staging alongside it. A captured project can contain its own `.swarm` or `.swarm-staging` entry. The Core snapshot is scoped to the Sandbox project directory. Older TaskPool hosts keep their existing publication policy.

## Compatible launch surfaces

Previously generated Subagents hosts are still directly runnable through their own entry point. The previous explicit Notes and Messages fixtures exercise the fixed observation and undeclared random string scripts. The explicit PeerMesh JSON fixture and prior Lead–Worker staged or Orders paths retain their benchmark roles. FATE preparation, single run, matrix and rescoring use explicit flags. Each uses its own fixtures rather than the ordinary project command.

[Prompt composition and exact texts](08-prompts.md) · [Workspace handoff](05-workspace-continuity.md) · [Report semantics](17-harness-reporting.md)

## Project capture budgets

The project host resolves the user's config module before capture and normalizes its `filePolicy` with the Runtime's resolver. It selects files from Git's tracked and non-ignored untracked inventory, or enumerates an ordinary directory without following links. It checks the path, mode, identity and advertised length of each opened file, copies in 64 KiB chunks into a private spool under the run's output directory, and checks identity, length and timestamps again. It records the selected paths, lengths, sizes, modes and SHA-256 values in `initial-files.json`. The durable manifest and prompt stay in the Run directory. The temporary source remains readable until the Harness has returned and the host has serialized its report. This lets an external Harness include `initial.files` in its JSON result. If a stop deadline expires while the Harness is still active, the host emits the timeout report and defers spool removal until the Harness settles.

A Harness can pass `context.initial.files` directly to `runtime.spawn`. The Runtime keeps the spooled source attached to the public FileTree view and uses its manifest identity for request replay. The Worker transport can read retained disk data without materializing the project's base64 strings on the Controller. Explicit FileTree inspection or cloning by a Harness materializes the requested bytes. Harnesses with a separate Git or Workspace import have their own import and storage constraints. A Harness which exposes file policy forwards the same configuration to `createRuntime` so capture, Worker admission, and file operations agree.

`context.captureProject(signal?)` uses the resolved project root, file policy and output-directory exclusion of the initial capture. The optional caller signal combines with the Run stop signal. Successful results own a temporary spool with `dispose()`. The caller disposes it after its final read, and the host removes any retained spools after the report is serialized and the Harness settles. Recapture leaves the original manifest and initial revision unchanged.

已派发控制返回 unknown 后，重试先读取原登记操作。Runtime 的内部回执查询只接受已有身份，Session 配置、context 和文本输入沿原生查询路径恢复结果，原生 interrupt 沿同一 interruptId 查询。通用 configure 帮助实现自动接入此查询；自定义处理器通过 registerAgentControls.reconcile 提供可信核对。回调可读取原始 payload，但不得以新身份重新派发工作。Subagents 还核对原控制覆盖的 Root 投递集合，只恢复当次丢弃的协作消息，后续新增输入的账本继续保留。PeerMesh 的 pending 成员停止通过同一成员的幂等停止入口继续收尾，先确认事件源关闭，再重试 Core 清理。

registerInput 的第四个可选参数是原操作的核对处理器。共享层保留首次捕获的 input、requestId 和 binding，只有已经派发且回执 unknown 才调用核对。Subagents 使用已登记 Root 输入的 Core 身份读取回执；TaskPool 使用首次反馈的 Agent/execution/fence，更新该原输入的处置并保留后来任务的归属。公共层在首次回执、迟到回执和主动核对之间只发布实际变化，已经确认的回执不被迟到 unknown 覆盖。

## Framework errors through the project Host

When an owned Runtime reports a framework failure, the exclusive runInput error can retain a recognized diagnostic and its original input receipt. When a wait ends without a recognized executor diagnostic, runInput creates a runtime/input_wait/input_wait_failed diagnostic using only its own Runtime, Agent, input request and known input identities. An accepted receipt remains accepted after a Host timeout or wait cancellation; an unknown admission remains unknown. The original input_timeout, wait_aborted, input_unknown or input_aborted code distinguishes these cases. Empty diagnostic facts make no claim about execution, upstream receipt, interruption confirmation or delivery. Only recognized receipt status, input identity and accepted disposition cross the Host boundary; arbitrary receipt properties are excluded. A direct exception through the Host keeps the framework code, scoped Runtime/Agent/input identities and recognized receipt in failure. The message is a fixed explanation selected from the framework diagnostic. HarnessSession applies its configured redactor before saving project-run.json and publishing completion. The 256 KiB public result retains the bounded failure facts when it truncates large optional business content. The shared runWithRuntime report path also retains recognized facts in businessFailure and keeps its close evidence independently.

RPC query or mutation rejection carries the same recognized framework fields beside the existing type, request id, Run id and code. The client decodes only schema-version-1 fields with bounded values. A legacy error frame containing only code produces the existing generic RPC error. Foreground command errors use the same projector, while a completed foreground Run prints the shared public result. Ordinary author exceptions still use the existing generic Host error message and omit stack, arbitrary details and unrecognized diagnostic objects. Registered Runtime observations also forward request-scoped modelDiagnostic events to the existing Harness event stream. These events retain their model request identity without changing the Harness business result.

## TypeScript author entry and source export

`anyswarm run ./harness.ts` starts a child Node process
with source maps enabled and forwards the remaining arguments and standard streams.
The parent forwards SIGINT and SIGTERM and returns the child's exit code. The
child installs synchronous module hooks before loading the trusted author entry.
These hooks lazily load the packaged SWC WebAssembly transformer for `.ts` and
`.mts` files. It compiles TypeScript constructs such as enums, erases explicit
type-only imports and exports, retains value imports and exports, and returns
ESM with inline source maps. The transformer preserves modern JavaScript syntax
and runs independently of Node's native type-stripping modes. Source read and
transform errors stop module loading before the Harness starts. The hooks override the
surrounding package's CommonJS interpretation for these source files. A relative
`.js` or `.mjs` import, absolute path or `file:` URL first resolves normally, then
falls back to the corresponding `.ts` or `.mts` source when the JavaScript file is
missing. This also covers a CLI Harness path converted to a file URL, such as the
First Harness RPC client's `new URL('./harness.js', import.meta.url)`. The fallback
changes only the URL pathname extension, preserving encoded filenames and URL
identity. An existing JavaScript file remains preferred. Ordinary installed
package resolution runs first. A missing `@anyswarm/core` dependency falls back to
the invoking CLI's public SDK entry. No hook is installed merely by importing the
SDK. The trusted Harness and configuration loading paths enable these same hooks,
so explicit foreground/RPC and the legacy repository foreground runner can
load TypeScript configuration modules as well.

The installed source-entry regression copies the package's four First Harness
TypeScript files into a directory without JavaScript or `dist`, invokes the local
CLI with the documented RPC command, and verifies admission and report creation
using an intentionally rejected configuration before Runtime allocation. The
release acceptance additionally runs that unchanged source client against the
same installed candidate and real Worker, checking the question, handoff, exported
bytes and cleanup alongside the compiled SDK/RPC paths.

An entry without a default Harness executes as an ordinary source program with
its original argv. A default Harness with `apiVersion: 1` and `run` is dispatched
through the same one-shot or RPC host used by explicit `--harness`. A source
entry accepts `--cwd`, `--config`, `--prompt` and `--output-dir`. Omitted prompt
uses `Run this Harness.` in one-shot mode. One-shot execution requests task
lifetime and provides no question channel. An interactive-only Harness needs an
explicit RPC or SDK client. RPC admits the first input over stdin.
The loader inspects the effective source before an implicit import. Modules
without a default export can stream stdout immediately.
When a TypeScript entry could export a Harness,
the first stdout write opens a private temporary file and unlinks its path.
The loader starts replaying to stdout before input arrives when the module adds
a stdin `data`, `readable`, or `keypress` listener, resumes the stream, or calls
`stdin.read()` during import. The stream's internal `read(0)` probes leave
buffering in place. Replay retains write
order, waits for output writes, and then restores live stdout. If that interactive
import produced stdout and exports a task Harness, the implicit foreground command
exits 1 and requests an explicit `--prompt` before it admits a Run.
For other imports, replay starts when evaluation returns or fails. The loader uses
stderr for an implicit foreground Harness or a failed import, and stdout for a
plain script. It restores the output writer,
removes its stdin listeners, restores its temporary `stdin.read` override and
closes the temporary file. A script that exits
directly during import writes pending output to stdout up to the stream's
backpressure limit, or leaves an active replay's queued writes in order.
A piped one-shot Run emits a single JSON result or launch error. RPC preserves
its JSONL protocol and bounded write queue regardless of terminal detection.
Source diagnostics and Harness console output go to stderr. Configuration
loading inside the Host records a stable configuration failure in the Run report.
In a non-Git author directory, untracked top-level `node_modules`, `.anyswarm-sdk` and Code recovery directories named `.anyswarm-code-recovery-` plus a six-character suffix are excluded from project capture. Explicit Git-tracked files at those paths keep the tracked-file capture behavior.

`anyswarm eject <name> --dir <target>` selects a packaged
application's source manifest. `example` selects `examples/authoring`. First Harness and Parallel Swarm use `examples/<id>/eject.json`. AutoResearch, Code and Subagents use `use-cases/<id>/eject.json`. Both trees are included in the SDK archive. The project compiler emits their modules under the matching `dist/` paths. Standalone package manifests stay in the source tree so the bundled modules run in the SDK package scope.
The version-1 manifest names its TypeScript entry, an explicit file list and optional additional npm dependencies. The engine
rejects absolute/traversal paths, private/runtime/build directories, secret-file
extensions and symlinks. It copies only regular listed files into a temporary
sibling directory, creates the SDK archive and generated package/provenance
files, and renames the complete export into place. A nonempty target fails before
writes. Failures remove the temporary export. Applications without a source
manifest return a reason identifying the missing application source.

The [export command](../../scripts/anyswarm-eject.ts) rejects the retired
`super` template before reading a manifest or creating a directory. The CLI
writes migration guidance to stderr and exits with status 1. Use the SDK
bundled with an existing export. For a new Harness, export `example`.
This command does not inspect or modify Personal state, sockets or processes.

The `subagents` manifest lists its project entry, business assembly, config,
controller, Service adapter, prompts and direct host demonstration. The
`parallel-swarm` manifest includes the actual phases, Board, evidence/export
validators and config. The `first-harness` manifest includes the handoff Service,
config, explicit SDK/RPC client and input directory. Each includes a local README
and downstream author `AGENTS.md`; the root repository's maintainer instructions
are not substituted for that guide. No new export wraps another bundled Harness
or imports a sibling example. Code, AutoResearch and the zero-Runtime
authoring fixture retain their existing manifests.

The exported package depends on `file:./.anyswarm-sdk/core.tgz`. That archive is
repacked from the actual invoking SDK with lifecycle scripts disabled. The
provenance file records the SDK name/version, npm installation source/integrity
when available, source build commit/dirty status, archive SHA-256, package file
inventory and content SHA-256. Format version 2 stores the inventory and digest
under `sdk.content`. The current command also reads version 1 exports from the
previous candidate. New exports omit the old fields so an older CLI rejects them
before loading source. Build provenance is generated into the package by
`scripts/build.ts`; it remains unknown when Git revision information was
unavailable. Before evaluating the entry, `anyswarm run` hashes the recorded inventory
of its own executable package. It resolves `@anyswarm/core` from the author entry
with Node's ESM conditions and the same CLI fallback used for imports. It checks
that the resolved file belongs to the inventory and that all listed package files
match the recorded digest. The same resolution guard stays active while the source
runs, including for nested and dynamic imports. It caches successful content
checks per package directory for the lifetime of the command. A mismatch before
entry evaluation exits 1, reports the error on stderr and points to `npm install`
and `npm run start` from the export directory. The generated start script uses
the locally bound CLI.
Source code can be edited independently of this SDK identity. No credentials
or Run records are selected by the source allowlist.

The lightweight exported Harness contains its own lifecycle, configuration and
business module. Its changed greeting is observable after editing `business.ts`.
It uses no model or Runtime resources. Application Issues own their complete
prompts, Services and source manifests for the same engine.
