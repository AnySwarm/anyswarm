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

## Single input and passive Board

`single.ts` mounts one ordered output stream, gives one member append permission,
registers its completion topic and supplies one explicit string input. The script
publishes that input once. The assertion counts one dispatch and one committed
output and checks complete cleanup.

`board.ts` exports `passiveBoard`. Its `read` and `write` operations use the `state`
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
retirement declarations. State is stored under one `state` transaction scope.
`inspect` returns only public context. `inbox` returns only messages addressed to
the current trusted subject. A suggestion can be accepted once by a different
member. Retirement requires an already published checkpoint owned by that member.
Subsequent public domain mutations from a retired identity are rejected.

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
