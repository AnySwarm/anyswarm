# 33. Expressiveness examples

The executable examples under `examples/swarm-program/expressiveness/` use the public
Build, Run, Analysis and Adapter entries. `index.ts` runs a single input baseline and
seven application policies. All decisions in this runner come from trusted scripts.
It neither launches a model nor reads model configuration. The seven policies are
small behavioral examples of the named architectures. Their assertions do not
reproduce an original paper's workload, scale or quality result.

After building, run `node dist/examples/swarm-program/expressiveness/index.js`.
It prints the outcome, execution state, resource state, record verdict and dispatch
count for each example, followed by the claim-policy diagnostic. Each exported
`run...` function can also be imported independently. There is no long-lived daemon
or shared mutable Run state between invocations.

## Shared execution and evidence

`common.ts` supplies request construction, validation, binding discovery and final
inspection. Each Program factory creates its Run-scoped references within setup.
The scripts receive only their current `AgentPort`. Domain operations use versioned
bindings and ordinary request IDs. A duplicate request uses the same ID and intent.
The claim diagnostic checks that replay returns the same operation ID.

The examples use `localProvider` and `scriptExecutor`. These in-process adapters
execute trusted code and do not isolate filesystem or network access. Explicit
barriers in the deterministic scripts arrange a reproducible conflict or read order.
They are application fixtures and are absent from the Medium implementations.
No script barrier establishes that a model can discover the same behavior.

Default limits are finite. Each example selects its member, queue, activation and
subscription counts. Turn and Run defaults are 5 and 15 seconds. The Git compiler
uses 15 and 30 seconds to include local subprocess work. An unexpected activation
failure fails the policy. Domain guards reject malformed input with `INVALID`,
conflicting state with `CONFLICT`, unauthorized domain writes with `DENIED`, and
exhausted explicit domain bounds with `FULL`. Those classifications cross the public
port through the shared command error vocabulary.

`recordMedium` can privately collect successful domain calls with their Host-selected
subject, generation, operation, input, output and operation ID. It clones the values
and does not decide or modify domain behavior. The call is recorded during the
handler, before the managed commit completes. Consequently a call trace alone cannot
prove a committed effect. Final inspection and the corresponding public receipts,
Run facts or independently read Git state supply that evidence. Raw call values can
contain private content and belong only in the experiment directory.

`inspect` waits for the Run report, requires stopped execution, released resources
and no unresolved operations, exports a record and requires its verdict to be
consistent. Business checks remain separate. Passive Board uses an operator stop
after quiescence and therefore reports `cancelled`. The other scripted policies
use `finishOn` or a Controller's explicit business completion. A stopped model or
an idle Host would not by itself establish a business result.

## Reference author policies and compatibility examples

The small examples described below retain their individual script and advanced Build/Controller contracts. The reference implementations under `reference/` are a separate entry family used by the fidelity drivers; [chapter 37](37-reference-fidelity.md) explains their complete domain flows. The distinction matters because a successful legacy mini-example does not establish a migrated reference Program's behavior.

The reference Board and compiler use author declarations on the existing Host. Legion and ScaleMAS use the same policy interface for timed rounds and fixed initial-set completion respectively. Both Agensh, Research and Teams entry paths also use that interface. `defineMedium` couples selected grants with the native tools; it can wrap an existing managed handler or refer to an attached deployment-owned adapter without replacing that service. Setup registers identities and access before dispatch opens. Default Session Profiles can consume those projected tools without a second route table. Existing low-level delegation, subscriptions and manual controls remain available.

Reliable serial callbacks carry exact member generation and Turn identity. They drive Legion cadence, Agensh account lifecycle, Research version-based continuation and Teams mailbox/shutdown decisions. Diagnostic `watch` remains an observer interface and can honestly report GAP without controlling these reference policies. Domain maps still retain pending commands, account admissions, draft versions and mailbox prefixes where those decisions belong to the application. A callback failure or unresolved execution cannot be promoted to business completion.

The reference controlled and live entries remain distinct: controlled setup can activate a full roster, whereas live Research and Teams initially activate only Lead; Agensh autonomous setup prepares the roster and its clock schedules kickoff. Completion is likewise explicit: passive Board/collaboration stay open for operator stop, fixed initial sets require every initial success, and live deliveries match the actual submitting Turn. The code's existence and local scripted coverage do not establish full installed fidelity, provider behavior or a new model-quality result.

## Single input and passive Board

`single.ts` mounts one ordered output stream, gives one member append permission,
registers its completion topic and supplies one explicit string input. The script
publishes that input once. The assertion counts one dispatch and one committed
output and checks complete cleanup.

`board.ts` defines `boardMedium` once and exports its managed definition as `passiveBoard`. The tools-only profile receives the generated read and write routes. The policy supplies per-member access and prompts, with no Controller or fixed-batch termination. Its `read` and `write` operations use the `state`
topic. Writes store an array in the Medium's key-value storage. Each entry records
the trusted subject and generation, text and operation ID. The caller cannot choose
its author. Reads return the current entries. Text must be a nonempty string no
longer than 4,096 characters. No operation appends a change, creates a subscription
or sends a notification.

`boardProgram` mounts that definition, spawns the requested members and grants only
read and write. It gives each member a distinct random fragment as its private
start input. The deterministic worker publishes its fragment, waits at a fixture
barrier, reads another author's original fragment and publishes the concatenation.
The default has four members and twelve domain calls. All three operations happen
within the same activation.

`verifyBoard` independently checks each original publication and the later combined
publication against a preceding read from another identity. Removing the read must
fail even when the combined text is correct. The Program contains no Controller
and the subscription limit is zero. A helper observes quiescence, requests a stop,
then performs final inspection. This provides no wake mechanism for an already
settled member.

## Legion lifecycle policy

`legion.ts` exports `legionProgram`, which can be supplied with another peer Profile.
The Program optionally mounts the same passive Board and starts three independent
members. Each receives two private observations. The Controller watches activation
settlement and sends the next ordinary round only to the member that just finished.
It deduplicates settlement by activation ID. It does not choose a task, inspect
private member memory or forward Board contents.

After every member has completed two work rounds, the Controller sends one final
input per member. It completes after all three finals settle. The default produces
nine activations. The same script with the Controller omitted performs one initial
round per member and then remains quiescent until an operator stop. This diagnostic
changes lifecycle policy while retaining the Board and worker implementation. With one or two execution slots, waiting in the Controller does
not occupy a member execution slot. Each member is serialized by the Host.

The script stores its two observations in private per-identity fixture memory.
Only the first input contains those observations. Without Board, final local
maxima are 5, 10 and 13. With Board, every work round publishes once, producing six
entries. Each final reads them and returns 13. Zero subscriptions remain in both
conditions. Script memory is only a model of retained context. Model-session
continuity needs the corresponding Executor's actual session evidence.

## Git compiler policy

`compiler.ts` creates an isolated temporary bare repository, a seed commit and three
independent clones. The seed contains `TEAM.md`, an unchanged composition module
and an empty `current_tasks` directory. It does not contain the three implementations.
All scripts inspect the same task order. Each attempts parser from the same base.
The first successful ordinary push owns the lock. Competing pushes are rejected.
A rejected member fetches, resets its clean branch to the updated remote and selects
an available task. The fixture barrier deliberately makes this race repeatable.

After all claims are present, each member verifies its stored lock identity, writes
its owned module, removes its own lock, commits and pushes. A publication rejected
because another member advanced the branch is rebuilt on the fetched head. The
script preserves already integrated peer files. Every member finally fetches the
shared result and runs the independent checks. The Controller verifies three
settlements, the integrated compiler and an empty lock directory before finishing.
The temporary seed, remote and clones are removed in `finally`.

The compiler fixture is reconstructed because the original independent validation
archive was unavailable. `compilerTeamInstructions` describes the exact grammar and
three interfaces. `compilerScaffold` composes lexer, parser and code generator.
`compilerValidCases` and `compilerInvalidCases` freeze eight opcode expectations and
ten rejected inputs. One additional invalid AST must be rejected.
`compilerCheckerSource` is a standalone Node checker that takes a candidate directory
and emits a count of 19 only after those assertions pass. It belongs in an independent
evaluation environment. The deterministic `compilerSources` are trusted fixture
implementations and must not be given to model participants.

Git author strings are not an authentication mechanism. The fixture records the
trusted Agent identity that launched each command and associates its claim and
publication commits. `verifyCompilerHistory` checks one holder and one publication
per module, matching identities, publication after claim and three distinct
contributors. A changed holder must fail. This example does not implement remote
user authentication, recovery of a crashed lock holder or same-file semantic merge.

## Agensh intent, negotiation and replacement

`agensh.ts` exports `agenshContext`. Its operations retain overlapping task declarations,
private messages, suggestions, accepted suggestions, public Git checkpoints and
retirement declarations. All operations use the same managed `state` transaction.
The Host supplies the trusted subject and operation ID. The Medium keeps these
rules in application code.

**Storage and write admission.** The 65,536-byte bound applies to each stored
JSON value and each returned reply. Appending all publications to one object
eventually causes `FULL`, even with short summaries. The example appends one
immutable item per successful operation and updates its log head in the same
transaction. Each item stores its value and the previous operation ID. The
public log and every recipient's private inbox have separate heads. SHA-256
of the JSON key components separates namespaces and bounds key length.
No public log entry includes message bodies or inbox positions.

Independent keys remember eligible message recipients, suggestion authors,
acceptances, each author's published commit identities and retirement. Checks
therefore cover older pages. Multiple claims can overlap. Only a different
member can accept a suggestion and only once. A member may retire only at
its own published checkpoint. Retired identities cannot mutate either log.
A transaction failure rolls back the new item, head and indexes together.
Replaying an identical mutating request with the same request identity uses
the Host receipt and does not append an item.

**Reading pages.** `inspect({})` starts at the latest public head. It follows
links backwards, takes up to 32,768 encoded bytes of entries including a
separator allowance and returns each category in chronological order. When
more entries exist, call `inspect({ before: page.older })` to resume strictly
before the oldest included item. Concurrent appends cannot shift that boundary.
The newest page also shows the last retirement when the handoff falls outside
the page. It can appear again in its original historical position. Identify it
by author and checkpoint. This leaves room in the reply for that extra record
even with an escaped 4,096-character reason. The Controller can still identify
a retiring member and a newcomer can locate the handoff.

`inbox({})` returns a chronological array addressed to the caller, with
the same page budget. Use the first returned message's `id` as `before`
for the preceding page. An empty array ends the walk. Message IDs are the
operation IDs returned by `send`. Both reads resolve a cursor only within the
caller's selected log. Invalid cursors and cross-inbox cursors fail with
`INVALID`. These are application cursors, separate from Host change cursors.
Both methods accept the original empty input. No subscription is introduced.
The retained log and indexes grow with the number of writes during the Run.
The example defines no migration from previous sample data, retention schedule
or cross-Run storage.


The scripted run starts two members with the same initial normalize intent. Both
claims succeed. A private negotiation leads one member to choose tokenize. That
member suggests lowercasing and publishes a real Git commit. The other member reads
the message and adopts the suggestion. Its expected-head write using the original
Git version is rejected. It reads the current head, writes and checks normalization,
publishes its checkpoint and requests retirement.

The workspace integration helper serializes only Git commit effects. It checks the
expected current head before writing a module and returns `CONFLICT` for a stale
version. It is trusted local application code, separate from Core and the context
Medium. It does not supply process or filesystem isolation.

The Controller acts only after a settled activation. It reads the public retirement
record, verifies that it belongs to that member, stops the member and requires a
confirmed stopped receipt. Only then does it create and bind the successor. The
maximum resident population is two, with three identities over the Run. The other
original member remains active while the successor arrives.

The successor starts with an empty private inbox. It reads the public checkpoints
and integrated Git files, implements count and publishes its own commit. The final
sample contains two words after normalization and tokenization. The verifier checks
both initial claims, the received negotiation before the changed claim, cross-member
suggestion acceptance, retirement and successor publication. The entire temporary
repository is removed after inspection. The example covers replacement during one
Run and does not opt into durable Controller recovery.

## ScaleMAS retrieval and reference policy

`scalemas.ts` exports `createKnowledgeMedium`. Publication stores an immutable
identifier, text, reference identifiers with nonempty reasons and the trusted
clock's publication time. Duplicate identifiers, self references, missing targets
and duplicate references fail. The published entry and every retrieval projection
omit the caller's identity. The Host and private experiment trace can still identify
who invoked publication.

Search tokenizes lower-case ASCII alphanumeric terms. It computes a small BM25
score with k1 of 1.2 and b of 0.75, then multiplies relevance by one plus weighted
incoming references. Each incoming reference's weight halves every `halfLifeMs`
(default 60,000 ms). References are weighted using their publication time. The
clock and half-life can be fixed for deterministic verification. A SHA-256 ordering
of entry ID and time epoch breaks equal scores and changes tie order over epochs.
The clock is trusted deployment input. Members cannot supply it in an operation.

Search returns only matching entries. Search and link visits require a limit from
one to eight, defaulting to eight. Visit can return the entry itself, outgoing
references or incoming references. No call returns more than its limit. These
operations expose named domain rules without changing the Host scheduler.

The script seeds nine entries, admits a member that publishes value 5, retires it,
then admits a fresh member. That member searches ten entries, receives eight and
publishes value 7 with a reasoned reference to the first. It retires before the
third member arrives. The third follows outgoing references and reads the current
entry, adds 5 and 7, then publishes 12 citing both. The Controller verifies the prior
member's stop before allocating the next. It never chooses a reference or transfers
private state. Independent checks reject a missing reference visit even when the
final total happens to be 12. This example tests a small in-Run corpus, not semantic
research quality or persistence across Runs.

## Research delegation and waiting

`research.ts` exports `researchMedium` and `researchProgram`. Setup mounts an evidence
Medium and a separate completion stream. It creates only Lead, grants its operations
and authorizes at most three direct helpers using one delegation template. Helpers
may read their own assignment and publish a finding. They receive no topology or
Lead output permission. The null initial child input is resolved by reading its
assignment from the Medium.

Lead registers a result subscription, creates one helper per available source,
binds the template, writes the assignment and starts the child. Returning lets the
single execution slot pass to helpers. Findings are stored with the trusted author
and assigned source and appended as changes. A change reactivates Lead, which reads
and acknowledges a page, inspects the accumulated findings and waits until its
current investigations are complete. Only conflicting years cause an additional
registry investigation. One source creates one helper, agreement creates two and
a contradiction creates three. A separate completion stream prevents an intermediate
finding from ending the Run.

The deterministic sources are local numeric fixtures. The helper's bounded simulated
I/O demonstrates overlapping work with two slots. It does not establish network
search, model judgment or research quality. The verifier checks assignment and
finding counts, distinct child identities, Lead inspection of every result and
actual conflicting evidence before the third helper is assigned.

## Agent Teams task and mailbox policy

`teams.ts` exports `teamMedium`. Task creation requires unique identifiers and only
already existing dependencies, which prevents cycles. Claim is an atomic conditional
write. It requires every dependency to have a final result and no current owner.
Completion requires the current owner, accepts a result only once and leaves the
result immutable. Member registration is capped at 32 and task creation at 32, with
at most 16 dependencies per task.

Members register their own trusted identities. Direct send requires registered,
distinct sender and recipient. The immutable inbox filters by the current subject.
The public task listing reveals task state and registered members, never private
message contents. This is an application mailbox, independent of model-client-native
team tools.

Lead creates left and right tasks and a summary depending on both. Lead recruits two
helpers through a delegation rule, binds the member preset and starts them. Both
attempt left. One owns it, the other claims right. The latter's attempt to claim the
blocked summary and to complete another member's task are rejected. The left owner
sends 7 directly. The right owner reads that message and adds its private 18, publishing
25. After the workers settle, the lifecycle Controller reactivates Lead. Lead reads
the task state, claims the now-eligible summary and completes it. The Controller ends
after Lead's summary turn settles.

This deterministic mailbox polling example requires two execution slots. It does
not claim single-slot progress. The verifier checks message delivery before adopted
completion and summary claim after the dependency results. Removing the inbox read
must fail. Separate transaction tests cover cycle rejection, blocked dependencies,
unowned completion, duplicate completion and unchanged accepted results.

## Same request, different claim semantics

`claims.ts` uses one Program, one member script and identical claim requests with
three Medium policies. Overlap accepts four different subjects. Exclusive accepts
one. Dependency accepts none until the readiness state is set. A second lifecycle
input makes that state ready, after which exactly one subject claims the dependency
policy. Request replay is checked through operation IDs. The diagnostic keeps the
meaning of claim in the Medium, with no architecture-specific scheduler branch.

## Model-driven knowledge, research and task Programs

The `live` directory adds trusted Programs and tool declarations for a deployment
that supplies native session Profiles. `Trial` separates Program, managed Medium
definitions, Role instructions and requested limits. A deployment selects backend,
model route and execution environment outside these examples. No Trial chooses a
provider account or launches a client on import.

`live/materials.ts` contains public source excerpts fixed at `40bfb34`, plus a
pre-cutover root excerpt from `0dcde79`. Each excerpt carries its original path,
revision and inclusive line range. The excerpts are task inputs. A later source
change requires updating the material and its independent expected conclusion
explicitly. They do not establish that a newer implementation has the same behavior.

### Sequential knowledge assessment

`knowledgeTrial` wraps the knowledge Medium used by the deterministic example
and a read-only source handler. It seeds ten short background entries and creates
one researcher. A fresh member can search, traverse references, publish and inspect
named source excerpts. The first three members investigate fixed topology,
Controller eligibility and Codex replay respectively. The fourth synthesizes a JSON
assessment with source locations, reasoned predecessor references and two declarative
plan checks. The prompts specify questions and the publication schema.

Each publication stores an anonymous receipt under its entry ID. A new
member gets that receipt only in a search or visit response. A direct claim
contains a boolean field and a verbatim supporting condition from an
inspected source. A carried claim names the earlier entry, its read receipt,
the field and value, and the complete deduplicated set of supporting
excerpts. The Controller and Executor guards come from separate source
entries. The Codex conclusion combines the predecessor's Executor premise
with the actual Codex profile setting. The summary carries three supported
claims, derives the plan results and lists the union of their source paths.
An unrelated statement with a correct citation ID fails independently of
the entry and evidence hashes.

Each member has one activation and no notifications. The Controller waits for that
activation to settle, stops the member and requires a confirmed stopped receipt.
It then creates the next identity with a fresh context. Only one member is resident.
After all four settle it finishes the Run. The source handler has no write operation
and returns only a named, preselected public excerpt. The knowledge clock is fixed
at 500,000 ms with a 60,000 ms half-life for reproducible ranking. This trial's live
results cannot measure time-driven decay. Deterministic Medium tests check the
exact half-life and epoch tie ordering separately.

`checks/knowledge.ts` independently reconstructs the seeded corpus and each subsequent
successful publication. It recomputes BM25 relevance, citation weight, ordering,
read bounds and graph traversal. It checks retrieved entry contents against the
stored immutable version and source responses against the pinned material, so a
correct identifier cannot conceal altered text. For model-origin references it requires an earlier
read result from a different member. A chain must contain at least two successive
cross-member adoptions, and final synthesis must cite two model predecessors. It
also checks four distinct, fresh native sessions, actual inspection of the relevant
source paths and the correct recovery statements.

The plan checks are declarative data. `verifyRecoveryPlans` builds fixed SDK programs
with and without a Controller, invokes the public Host planner in a temporary private
directory and compares the observed results with the assessment. It never executes
model-provided JavaScript. Final result inspection and temporary-directory cleanup
remain required even when all plan checks pass.

### Export research with source conflict

`researchTrial` uses one common Lead policy for three source catalogs. One catalog
has a single current root entry. Another has that entry and a corroborating current
guide. The third replaces the guide with the older root excerpt. Lead sees document
identifiers and the authoritative-registry rule. It cannot read source text directly
through its available tools.

Lead creates an investigator through the Host delegation, binds its preset, assigns
a document and starts the child. The model passes the returned `childId` string to
the later operations. A serialized spawn reply is a different string. The session
adapter rejects that string at bind and start. The assignment Medium also has to
check its own recipients before reserving a document.

Each trial starts with an empty set of investigators. The Controller observes
`binding.changed` facts for this research Medium and excludes the Lead. Only a
peer with the effective `task`, `source` and `publish` grants on `state` enters
the set. Losing the preset removes it. The only possible peers in this Program
are investigators created by the Lead. This in-memory view is local to the
trial. It is not restored after a restart. Assigning an unknown ID, an unbound
child or the Lead itself returns `DENIED` without consuming the source. If a
binding has not been observed yet, the caller can retry with a new request after
the grant is visible. Duplicate child or source assignments return `CONFLICT`.

An investigator can inspect only its assigned document. Its finding records
the trusted child identity, assigned source, source revision, normalized runtime
export names and an exact evidence quote from that document. Findings append a
state change, which reactivates the subscribed Lead after it yields the single slot.

Lead must read actual findings before deciding whether another investigation is
needed. The authoritative entry can be assigned only after all base findings exist
and disagree. The rule protects the evidence-dependent question without hard-coding
a number of helpers in the Program. The same delegation allows up to three children
in every condition. The intended observed counts are one, two and three.

A separate answer Medium accepts one structured conclusion. It does not terminate
the Run inside the tool call. After Lead settles, the Controller checks whether a
conclusion has been submitted and explicitly finishes. This lets the native client
receive its last tool result and end normally. No external actor can supply
missing work in this example. If `run.quiescent` arrives without a completed
answer, the Controller fails the Run and the Host releases the leases. This avoids
spending the rest of the window waiting for an impossible wake. The Controller
does not create helpers or choose their assignments.

`checks/research.ts` correlates spawn, binding, assignment, child start, actual source
read, publication and Lead inspection. It checks each finding's runtime exports
against that document, the exact source excerpt against the pinned revision, and
each delivered finding against an earlier successful publication. It requires those steps in causal order,
checks the current root export set and revision independently, and checks conflicting
findings delivered to Lead before the third spawn. Execution facts must show one
active slot throughout. Missing source reads, changed identities or an early third
spawn invalidate an otherwise correct final answer.

### Offline report task team

`teamsTrial` gives Lead only assembly tools. Lead registers, creates execution,
resources and their dependent summary, then creates three independent teammates.
Members choose ready tasks themselves through the shared task Medium. As long as
one member is writing the final command, repeatedly activating idle peers can
exhaust the whole team's budget. The live Program uses the following rule.

1. The Medium appends a change carrying `null` to `state` in the same transaction
   as a new registration, task creation, claim, direct message or completed task.
   Rejoining, reads and rejected operations produce no change. The Host records
   the operation and caller in `medium.committed`. No message body or recipient
   enters this change. The member tools expose no change feed or subscription.
2. The Controller watches Run facts. It records the sequence of each dispatch,
   the latest team change and the last settled activation for each waiting peer.
   A waiting peer receives a generic continuation only after a change newer
   than its dispatch. Several changes during one turn require only one
   continuation. A read-only pass on unchanged state leaves the peer waiting.
   A private send can therefore resume a waiting teammate before the sender's
   turn finishes. The sender still needs to use the mailbox. Every member must
   read its own inbox and choose its own actions.
3. On a member settlement or a change with waiting members, the Controller
   inspects the task list. A completed summary suppresses further continuations.
   Only its owner's settled activation completes the Run. The Controller
   records pending continuations until it sees their dispatch, so an older
   quiescence event cannot declare failure while work is already queued.
   Quiescence without a continuation or a completed summary fails the Run.
   The bounds remain four seats, four concurrent turns, 32 activations and
   no subscriptions. The deterministic two-peer example keeps its own polling
   rule and requires at least two execution slots.

The report Medium reuses the deterministic task, ownership, dependency and mailbox
rules. An additional `brief` operation returns a brief only to the current task owner.
The resources owner receives a private field/value codec generated freshly by the Trial factory. Its partial function must
take that codec as a parameter. Public partial source and notes are rejected if they
contain the codec's private strings. The owner sends the codec directly to the other
two teammates. Lead has no mailbox tool. To make private transfer observable, the
resources owner cannot claim final summary.

The summary owner reads both completed partial sources and its actual private inbox,
constructs a standalone Node program reading JSON from stdin, writes `report.mjs`
and submits its exact source as the final task result. The final program may contain
the transferred codec. Only the registered owner can complete a task, and final
summary cannot be claimed before both dependencies have results. The Controller
finishes only after a settled turn leaves a completed summary in authoritative state.

`teamCandidate` returns the unique committed final source and checks its byte bound.
It does not evaluate that source. `teamChecks` freezes three independent semantic inputs
and expected complete, pending and inconclusive outputs. `teamChecksFor` substitutes
this Run's private schema from the recorded resource brief, retaining those expectations. Deployment runs the
candidate and those checks in an isolated evaluation environment. The evidence
checker also proves three actual recruits, ownership and dependency order, a private
brief, a direct message from its holder, that message being read unchanged by a different final
integrator, both completed predecessor sources being read by that integrator before
publication, and the received codec entering the final source. The committed final
source must match the actual submitted tool arguments. It rejects a public
partial artifact that leaked the codec.

Native-transport fixture tests drive these Trials through public `sessionProfile`
with deterministic client frames. They exercise real Host grants, requests and
transactions while producing controlled native session events. They never call a
remote model and must not be reported as real model acceptance. Their negative
controls remove delivered evidence, corrupt ranking scores, change authors and move
a required event before its prerequisite. Independent formal trials must still
supply authentic native clients and actual model decisions.

The formal report team also collects `report.mjs` from the actual summary
owner's stopped workspace. The final bytes must match the published source.
Lead is excluded as a direct-message recipient. The controller completes
only when the summary owner settles after publishing. The independent
[verification runner](36-expressiveness-verification.md) tests the command
with three separate private inputs and validates the publication against
the two owners, direct message, declared mapping and task graph.
