# Prompts and model-visible instructions

## Swarm Program process inputs

The [process adapter](../../src/process/index.ts) receives the current activation and its scoped port. A trusted command reads one JSON line containing `self`, `activation`, `cause` and the current binding projection. Its tool requests and the replies use the same line protocol. The application owns any additional model instructions inside that command.

On Darwin the live Program prepends `Member: ${entry.state.name}` and `Only use the listed project tools. No shell or project scripts.` on separate lines before the ordinary activation prompt. The name is assigned by the owner. The Host sends the resulting text through the controlled Codex turn. On thread creation it supplies the following dynamic functions. Each takes an object with no additional properties. All have a required string path. Check and write also require string text.

- `project_read` — “Read a UTF-8 file at the project root. No links or hidden files.”
- `project_check` — “Test exact file contents against expected text. Never executes code.”
- `project_write` — “Create or replace a project-root text file. No links or hidden files.” Only for explicit workspace-write.

The tool result is the serialized text, comparison outcome, write confirmation or denial. Resume reuses the thread and each invocation still checks the current allowlist.

For `codexExecutor` the host selects the configured Medium and topic from current grants for managed, receipted appends. Only a nonempty string on `start` or `input` reaches the CLI. The complete prompt is that string, unchanged, sent by `child.stdin.end(input)`. No roster, grant, proof, wrapper or repository system text is added. Invalid input or a missing grant ends the turn before the command starts. The CLI can construct its own additional context. AnySwarm cannot recover that context from the activation.

The command is `codex exec --skip-git-repo-check --ephemeral --sandbox read-only --color never --output-schema <schema> -`. The [complete schema](../../src/process/intent.schema.json) requires a single string property `value` and forbids additional properties. Only after successful exit and writer clearance does the host parse the output and attempt a scoped append under `result-<activation ID>`. The model cannot select an operation or destination. The [opt-in probe](../../test/m2a/codex-probe.ts) supplies exactly `Do not use any tools. Return exactly {"value":"SWARM_OK"}.` as its input. Neither this probe text nor the loopback server's fixed reply is a production default.

## Swarm Program Gateway requests

The trusted script supplies the entire input object to `model.request(alias, body, request)` during an activation. There is no fixed instruction prefix or repository prompt template. The [transport](../../src/gateway/transport.ts) snapshots the JSON, rejects caller-supplied `model`, `stream` and `background`, injects the chosen route's model and `stream: false`, and serializes the canonical object. Queueing happens after this snapshot. No transcript, Agent identity, tool list or other activation context is implicitly inserted into the body.

At grant time the transport sends one HTTP POST to the configured HTTPS endpoint, with loopback HTTP permitted for local endpoints. Headers select JSON, the host-generated operation ID as `Idempotency-Key` and optional bearer authentication. Redirects fail and no request is retried by the transport. Each direction defaults to a 256 KiB limit. An accepted reply requires HTTP 200 and one UTF-8 JSON object without an error. When present, status must equal `completed`. The caller receives a copy of the response. The [live probe](../../test/m3/live.ts) uses operator-supplied `ANYSWARM_M3_INPUT` and `ANYSWARM_M3_MAX_OUTPUT`, then independently checks completion, nonempty assistant text and metered usage. See [accounting](30-swarm-program.md#m3-shared-model-admission).

## Resumable Codex turns

The [session executor](../../src/codex/index.ts) starts a trusted [worker](../../src/codex/worker.ts) under the process supervisor. Before launching a model the worker requires a local receipted append grant for the configured destination. For a change it reads one item and first looks up the output by subscription and change ID. A committed output skips the model and proceeds to acknowledgement. Any unresolved receipt fails the turn. For an explicit activation the input is its value. Strings pass unchanged. Objects, numbers, booleans and null use `JSON.stringify`. There is no extra text prefix, prompt for compaction, or automatic sharing of other members' histories.

The [app-server client](../../src/codex/turn.ts) sends optional deployment instructions verbatim in `developerInstructions` on `thread/start` or `thread/resume` and the text in the sole `turn/start` input. The [two-reviewer example](../../examples/swarm-program/codex.ts) sends objects with `revision` and `draft` in the input and assigns these instructions respectively.

- `Find subtle correctness errors. Compare revisions within this thread.`
- `Review runtime and memory cost. Compare revisions within this thread.`

The external client retains its own history and configuration. A stopped activation is not proof of provider cancellation. Only a completed turn with a final nonempty answer can be submitted. An append or ack failure is never converted to model feedback. Until the output commits, another attempt may incur another charge. See the [source manifest](prompts/source-manifest.json) and [migration details](31-program-cutover.md).

## Session Profiles and in-turn tools

The [session projection](32-sessions.md) and [native clients](34-native-sessions.md)
also support model-driven work with user operations. The
[exact template appendix](prompts/session-inputs.md) preserves the author-supplied
instructions, schemas, role choices, task briefs, source excerpts, Git workspace
text and the additional FreeHand discovery text. The appendix is generated
from the composition expressions. It describes possible inputs. It cannot
establish which of them a client actually sent.

The deployment obtains settings from its fixed configuration or its callback
on the trusted Agent and activation. The optional `instructions` string and
permitted `{ name, description, inputSchema }` descriptors travel in the
session start line. The projection retains targets, request-key functions,
authority and child handles on the Host. Explicit inputs are sent as strings
unchanged or as JSON. A change activation supplies the data of the first item
read from its proven page. A delegated child's initial value is JSON `null`.
The verdict of a tool call is sent as its JSON value on success and a code on
failure. A protocol error or unconfirmed stop can terminate the process without
a further model message. There is no Host-authored natural-language repair
prompt, compaction summary, inherited teammate history or replay of an old
answer.

| Client | Actual instruction, input and tool send path |
| --- | --- |
| Codex | The deployment string is `developerInstructions` on thread creation or resume. The only `turn/start` input is the activation text. Dynamic tools are supplied on thread creation. Codex can advertise nested declarations inside `functions.exec`. Its `item/tool/call` reply contains a JSON text block. |
| Pi | The session's system-prompt callback returns the configured string. `session.prompt` receives the activation text. Registered custom tools return a text block and structured details. |
| DSH | The ACP profile supplies the deployment string as `personaPrefix`. `session/prompt` sends the activation text. The session receives an authenticated, activation-local MCP server. Calls and I/O follow that server's list and call protocol. |
| FreeHand | The private HOME contains `AGENTS.md` composed from instructions, discovery commands, configured executable, and tool schemas. The ACP prompt sends the activation text. The model uses bash to reach the MCP client. The bash result can wrap the JSON reply and process status. |

External clients can add their own system text, environment context and
retained messages. The deployment cannot infer those bytes from an SDK
template. The experiment route separately fingerprints the complete outgoing
body, tool rosters, response calls and returned content blocks. The local
scripted endpoint can inspect actual payloads without asking a provider for
inference. No real provider transcript is generated into this documentation.

The experiment assembly in `sample.ts` appends one shared instruction to
each role's deployment string before computing the registration digest.
It asks for nonempty final text even when the last useful action was a
tool call. It preserves explicit answer formats and otherwise asks for a
brief status. It never supplies a business result. The general SDK and
other applications do not append this instruction.

### Inputs chosen by the example Programs

* P0–P5 and B generate each private fragment from eight random bytes encoded
  as lowercase hex. Only the pair variant adds a second explicit instruction.
  The member chooses which peer to read. FL supplies two fragments and an
  explicit follow-up. Its fault replaces exactly one already committed reply
  with `{"code":"UNKNOWN"}` on the return path.
* L0 and L1 supply `{phase:"work",round:1,values:[...]}` with one of
  `[2,5]`, `[10,4]` or `[6,13]`. Later inputs are
  `{phase:"work",round:2}` and `{phase:"final",round:3}`.
  No values or calculated answers are forwarded with a continuation.
* G0, FG, A0 and FA give each member an independent checkout. The initial
  user instructions select the common contract in `TEAM.md`. A member must
  actually open it to read its contents. A0 and FA also supply a newcomer
  flag and a per-member marker from 16 random bytes. Git authentication and
  the model route's temporary credential are deployment inputs, never task text.
* The hour-long Programs share role text across their initial members.
  `phase`, per-member round number, newcomer status, any interruption flag
  and the floored number of seconds remaining come from the Program's
  observed lifecycle and common clock. Only the first Agensh activation for
  each member receives a fresh private marker. A replacement receives a new
  personal context. No previous private message is copied into its prompt.
* S uses four successive research briefs. Knowledge entries, citations and
  retrieved source excerpts arrive through the corresponding operation.
  R1–R3 share one Lead instruction and one investigator instruction. Catalog
  choices and permitted sources depend on the registered input. A Lead
  receives changes from the publication subscription. T first activates the
  Lead with the task graph requirements. Teammates obtain the brief for a
  claimed task on demand. The resource owner receives three private mapping
  strings with random six-byte suffixes. The controller's continuation text
  contains neither that mapping nor a completed result.

The [verification manual](36-expressiveness-verification.md) distinguishes
these controlled choices from events that a model might initiate on its own.

## Reference Programs

The [generated templates](prompts/session-inputs.md) include the reference role builders,
tool schemas, workload prompts and dynamic instructions. See [the comparison
manual](37-reference-fidelity.md) for the corresponding execution rules.
Controlled model decisions live in the registered cases and local responders.
They select external actions and never become system prompts. The actual first
and follow-up requests are retained in private evidence when the fixture
observes a native model input. A compiled template alone does not prove receipt.

* B reuses the existing board role and inputs. G appends a remote alias and
  generation number to the shared task. README and TEAM come from the public
  task seed, which includes the existing compiler interface text. Fresh
  generations have no predecessor conversation.
* L selects first, regular, recovery or final text using phase and reason. The
  JSON input includes member name, phase, round, reason and pending message
  identifiers. Matched instruction text comes from the locked upstream
  [team file](https://github.com/huggingface/legion/blob/0a195b7c72e176e56b66aad9544192f91da046db/experiments/programbench/team.md)
  and folded scalars in [team.yaml](https://github.com/huggingface/legion/blob/0a195b7c72e176e56b66aad9544192f91da046db/experiments/programbench/team.yaml).
  The application combines the pinned public task instruction, team role and
  tool/path mapping as Pi settings. Only the active command enters the prompt.
* A renders skill briefs before account name, worker count, organization,
  channel, tool prefixes and benchmark text. The matched adapter uses the
  exported original [task templates](https://github.com/microsoft/Agensh/tree/b1b4a11e67d5dae759240b56c2babbbbf1344f73/tasks/programbench/prompts).
  The role enters Codex developer instructions. Kickoff substitutes the
  task brief, including the ProgramBench instance. The generic fallback
  includes the generation and a public Board snapshot. A direct message
  or gist appended to a tool result is a separate input boundary from an
  ordinary group wake. The delivery ledger distinguishes prepared from
  emitted replies. Group batches render the last 32 texts, optionally followed
  by a recipient-relative history reference and earlier mention count, then
  the public Board snapshot. The private JSONL body travels separately to the
  worker through stdin. The System, notice and route wrappers take self and activation from trusted `SessionIO.start` before encoding and preserve it independently of the staged payload. The process wrapper adds the history only to this
  account's matching group turn. A later ordinary turn uses a plain start
  frame. A notice appended to a tool result advances the inbox and gist
  cursor only on a matching, current emission receipt.
  Retirement stops that account's native turn.
* S uses the same question, tool roster and source addresses for each peer.
  The search DTO omits attribution and scores. R starts the Lead with the
  question and document catalog. It sends assigned source references to
  investigators, changed findings to the Lead, the submitted claims to the
  citation member and its audit back to the Lead. T starts the Lead with
  task dependencies and suggested owners. Later activations derive from task
  state and unread direct messages. The private brief requires task ownership.
* Session tools include only authorized grants. A guarded provider request
  precedes its own reply. The operator can inspect request and tool digests,
  client events and independent effects. The repository cannot recover omitted
  provider context or equate operator access with member visibility.

The optional ScaleMAS history deployment starts a new native thread for each
decision. The ordinary member instructions are extended with the generated
decision contract. The JSON input carries the task, summary, retained turns,
tool schemas and remaining action and group budgets. At ten turns, a separate
no-tool request sends the prior summary and seven oldest turns to the same
backend and model with the summary instruction. The next decision includes
the returned summary and three recent turns. The controlled S08 check inspects
the requests received by the local endpoint. The short live workload uses
ordinary native tools and does not assume that a client compacts at this point.

In the reference Teams report workload, only the resource task brief carries
the private mapping. For each of the three named fields the deployment takes
the first 16 hex digits of SHA-256 over a private random seed followed by
`/report/` and the field name. The other member prompts have no mapping.
The Research finish tool accepts an empty argument object after citation
review. The returned text is rendered by the workspace from the audited rows.

The live passive Board now shares the existing experiment completion
instruction. The launcher appends it to the ordinary peer instructions before
registering the role and sending the request. It requires nonempty final
text even when the last tool already committed. This does not add a third tool,
a subscription or an extra turn. A model may still fail to produce that text.

The reference compiler role and seeded TEAM.md name the protected inputs.
A rejected push can mean a protected file changed. The member must inspect
the server response before inferring contention and keep new documentation
in its own file. Locks remain the responsibility of the writer.

The Legion post tool describes the general channel, explicit null for a new
thread and positive IDs for replies. The same schema reaches Pi through the
Session profile. The application never guesses whether a numeric ID was
intended to mean an absent parent.

The passive Board's generated tool names, descriptions, routes and input schemas come from the operation declaration in the [template inventory](prompts/session-inputs.md). Policy spawn carries the literal private fragment. The compiler composes the same task, remote and domain generation before calling input. The policy layer adds no prompt text. The diagnostic event queue does not send model input.

### Author-policy composition and actual send boundaries

`definePolicy` does not prepend instructions or turn diagnostic events into model input. Its setup and serialized callback call `s.input` with the application-composed value. `sessionProfile` serializes that value exactly as described above and projects the selected Medium tools before constructing the start envelope. The same pre-encoding envelope is supplied to trusted Environment decorators as `io.start`; a staging wrapper may change `io.input` without changing the member/Turn identity. The separate executor-accepted and validated Session-open receipts are structural control evidence, not snapshots of a provider's private context.

Legion's callback chooses first/ordinary/recovery/final text from the existing templates and sends the prepared name, phase, round, reason and message IDs. Automatic ticks and explicit `Handle.tick` use the same injected clock; a tick with no due command sends no prompt. A refused input restores its reserved notices rather than composing an empty follow-up. ScaleMAS initial peers retain their question and tool roster; fixed initial-set completion and group stepping add no prompt or client compaction request.

Agensh setup registers current accounts before dispatch. The autonomous policy sends kickoff only when the seat's stagger is due, and later inputs come from the application's selected durable inbox batch. Explicit refusal permits a fresh kickoff command; an uncertain batch is not reconstructed and replayed automatically. The reply wrapper excludes IDs reserved for this account and Turn's prompt before leasing notices for a tool response. Other pending private notices remain eligible. The exclusion alone does not mark an input as received. A later validated call or final for the prepared prompt confirms only its reserved IDs, including notices still attached to an expired tool lease. This prevents a third turn from repeating a private message that the second turn already received. Idle/publication/deadline nudges still originate in SkillPolicy and external messaging. Replacement composes a new account's kickoff and public snapshot, without copying predecessor private messages or Session state.

Live Research initially sends only the Lead question/catalog. Subsequent investigator source sets, Citation draft and Lead findings/audit inputs derive from current persisted domain versions. Busy inputs are deferred and rechecked after settlement. A final delivery is the canonical audited workspace rendering, tied to the Lead's authenticated finishing Turn; no controller supplies a replacement answer. Controlled Research can submit all configured initial inputs or remain open for explicit continuation.

Both Teams entries derive tool visibility and grants from their role selections. Controlled setup sends its configured initial messages; live setup sends only the Lead's task graph and suggested owners. Later private messages are attached only to the selected recipient's reserved prefix. Consuming mail without a change to its through-position or the task graph does not generate a second prompt for the same pending task. Busy checkpoints return pending messages alongside the original tool result and retain that Turn's consumption binding. Shutdown approval and live final submission are bound to the actual calling Turn, rather than inferred from a later successful response. These conditions change when inputs are admitted and confirmed; they do not add new role text, inherited history or model feedback templates.

## Shared Workspace example

The [four-peer Policy](../../examples/swarm-program/workspace/index.ts) passes the caller's goal unchanged as every initial prompt, including the replacement. No project name, Host path or extra tool declaration is appended. The [regression driver](../../scripts/workspace-regression.ts) supplies this fixed goal through that same Policy and session input path.

> Repair two injected regressions in this AnySwarm checkout. planSwarm must convert positive seconds to milliseconds and report the same deadline in limits and effective. Keep all other units and caps working. Coordinate directly using shared project files, check the work of other peers, and leave one coherent fix. Do not change the acceptance tests or use outside files. The Host will rebuild and check the result after the team exits.

The scripted transport reads the envelope and performs its deterministic file operations without a provider request. The native deployment passes the prompt to Pi through the normal session worker. Files selected by peers and external client context are not determined by this template.

For the built-in Pi worker in a shared project, the outbound payload hook substitutes `.` for the real cwd, `~` for the private HOME, `[pi]` for the client package directory and `[account]` for the OS account home when known. The transformation follows Pi's own request preparation and covers literal strings in the developer message, conversation and tool results. These aliases are presentation values. The command still runs in the verified real directory. Authentication stays in the provider transport.

Shared explicit Codex, DSH and FreeHand requests use the same string substitutions at the HTTP boundary, including `~` for the per-thread state directory, `[tmp]` for a distinct private TMPDIR and `[credential]` for the temporary loopback bearer. The longest known prefixes match first. The real cwd is still used for thread start and resume and ACP session creation, load and resume. The local route adds no instructions. In shared mode FreeHand replaces the two executable-path lines with `If freehand is absent from PATH, use "$ANYSWARM_FREEHAND" as the executable.` The launcher supplies that variable from the configured binary or the default executable. [Native sessions](34-native-sessions.md) gives the complete private prompt and send sequence.

## Live control and local sign-in

The [complete live instructions and plugin Skill](prompts/live-control.md) are generated from their repository sources. The owner conversation chooses a compact goal, constraints, prior findings, verification and finite budget. The service never reads or imports that conversation's history. `InteractiveRun.prompt` sends `Shared goal revision N`, the current owner goal, the literal peer instructions and an optional targeted note, separated by blank lines. Initial spawn, a later idle input, a queued busy input and an evidence-triggered continuation all use that composition. A continuation appends the literal continuation instruction. Broadcast changes the shared revision; a targeted note does not. Redirect clears all obsolete notes before stopping writers. Ticks and inspection send no model input. The private completion summary is a fixed status string, not the native final answer.

`localCodexProfile` passes the composed input to the ordinary session envelope. A local signed-in member receives no team-management tools or account material in its prompt. The app-server starts in the private state directory and reads provider/model from the selected account's configuration there before starting the project thread. It pins those choices when starting/resuming the thread, disables recursive agents, plugins, MCP servers, project documentation and web search, and declines every approval request. Codex still composes its own provider context; the repository does not claim that its complete native context is recoverable from these literals. A successful `turn/steer` sends the same composed goal/note only to the checked current native turn. A failed or uncertain steering call is never repeated through the queued-input route.

### Linux project-only Gateway input

The Host sends the ordinary local Codex turn text with a named permissions profile. No extra prompt grants authority. The pinned client supplies its own native permission and shell descriptions. The [loopback route](34-native-sessions.md#linux-project-only-local-gateway) checks both function names and projects known path prefixes in each serialized provider request, including resumed history and tool output. Only exec_command and write_stdin are accepted. No repository-defined dynamic tools or skills are supplied.
