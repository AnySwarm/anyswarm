# 36. Expressiveness verification

The [experiment entry point](../../benchmarks/expressiveness/README.md) tests
a specific installation. [Programs and media](33-expressiveness-examples.md)
own the collaboration rules. The [session Profile](32-sessions.md) connects
the currently authorized member to a native client. A separate experimental
runner prepares resources, observes actual traffic, applies declared faults
and seals evidence. These responsibilities are outside the scheduler. The
existing single-member examples, script Executor and read-only Codex
adapters retain their existing entry points.

A controller-free trial records the first observed member failure independently
of operator cleanup. On a lost watch window the operator checks the latest Run
state. For failures before closing, the driver joins the activation to session
inputs and reports a missing final only when no final frame was observed.
Failures during shutdown cannot establish which member triggered the stop.

## What changes between trials

| Application input | Behavior under test | Independent constraint |
| --- | --- | --- |
| Board and two-turn exchange | Each member decides when to read the passive shared state | A distinct author's previously committed fragment must appear in the later combination |
| Legion | Per-member settled events lead to another input, with optional sharing | Two work turns plus one final, no subscriptions, no private input in continuation text |
| Compiler team | Git implements discovery, claims, rejection and publication | Authenticated pushes, object ancestry, same initial tree and actual module tests |
| Agensh | Multiple intentions can coexist, peers negotiate and a member can retire | Stop and release before a fresh identity, public checkpoint, new contribution |
| ScaleMAS | Entries survive authors and can be reused anonymously | Bounded retrieval, recomputed ranking, traversal, citations and SDK planning checks |
| Research | The Lead creates its own investigators according to evidence | One permit, actual delegation operations, findings before escalation and correct citations |
| Team | The Lead creates tasks and recruits peers | Ownership, dependencies, a private transfer and an executable report matching the stopped file |

Across these cases the installed Host, binding checks, execution permits,
native drivers, resource ownership and replay rules stay fixed. The
application sources in `examples/swarm-program/expressiveness/live/` define
the control flow, roles and tools. The Git trial also supplies an external
repository policy, a member helper and team instructions. `sample.ts` chooses
the application and produces hashes of the role instructions, visible tool
specifications, managed manifests and initial Git files. The full staged
inventory covers executable callbacks and templates whose function bodies are
not represented by JSON. [Model inputs](08-prompts.md) explains variable fields.

## Installation and admission

1. `stage.mjs` checks a clean Git revision and build provenance. It copies a
   specified archive into a new consumer outside any Git checkout, runs an
   offline install with an empty cache and disabled scripts, and runs the
   installed package and extension checks. The extension changes identifiers,
   registers a separate client and checks an unsupported deployment. The
   staged application is copied from the installed examples. The experiment
   runner and Python evaluators are copied separately from the reviewed
   checkout. SDK resolution uses the consumer's public package entries.
2. The native image is built from that archive's package metadata and
   runtime files. It contains the clients and supervisory relay. Each long
   task layer adds an execute-only reference and permitted documentation.
   Evaluation inputs and tests remain outside the member image. Operators
   pin the resulting image IDs, evaluator revision, branch archives and
   checker identities separately.
3. `freeze` verifies staged file hashes, resolves deployments and writes a
   new private `registration.json`. Each row records a case and independent
   experiment ID, capacity, backend, environment, application digests, model,
   effort and a digest of the route. Local execution also fingerprints the
   native binary and its code-mode helper. Remote execution records the
   inspected image ID and embedded archive SHA-256. The OpenSandbox service
   address and gateway are fingerprinted without its key. A trusted external
   registration holds the SHA-256 of this file. Freezing makes no inference
   requests and grants no spending permission.
4. Every later command verifies the supplied pin, staged files, Node version
   and case definitions again. `run` checks the selected configuration against
   its registration, acquires the campaign's exclusive directory lock and
   creates the case directory exactly once. A crash can leave the lock behind.
   Reconcile native, Git and provider resources before allowing new work.
   An existing case directory cannot be used to replace the original sample.

The private deployment module is executable operator code. It supplies the
headers for a single upstream Responses endpoint. Only `freeze` and `run`
load it. Operators must supply trusted staged files and a trusted evaluator.
An untrusted actor able to replace the verifier or every external pin can
fabricate a different installation.

## One working window

`runSample` creates a private route and prepares the selected environment.
A Git case also creates one bare repository and authenticated Git service.
The Host starts only the roles the Program declares. The Provider prepares
each lease before initial activation. The two-person configuration trials
create detached worktrees at the same seed. The Git trials use independent
clones. The local configuration trial deliberately retains staged, unstaged
and untracked source files in a disposable repository. It checks their
contents together with the index, worktree registry, HEAD and refs after
release. No trial manipulates an operator's existing project.

The clock starts once, at the end of initial Program setup, before the Host
dispatches work. Preparation of later members, additional turns and final
checks consume this same window. The monotonic clock gates new requests,
caps one case at 3,600 seconds and cancels in-flight transfers when sealed.
The Host deadline allows 180 seconds of additional orchestration time and
its cleanup budget is 60 seconds. Native member stop confirmation waits at
most 30 seconds in the session Profile. Neither timeout grants extra model
or publication time. On window expiry the runner requests an operator stop.
On earlier completion it seals the route during finalization. At sealing,
Git freezes the accepted main ref, denies new writes and stops pending write
processes. Verification compares the frozen head to the actual ref and
rejects accepted transactions outside the window.

The Host supplies a separate random bearer for each activation. The route
checks the current ticket, method, path, model, effort and request size.
It refuses background work, stored responses and redirects. It supplies the
registered effort when absent. Caller cookies and authorization are never
forwarded. The upstream receives only the configured authentication and
explicit transport headers. The ticket expires when its activation exits,
including interruption. The trial route holds one response in memory
(up to 32 MiB) until its terminal completion. It forwards the completed
bytes once, including the original event framing. A partial stream never
reaches the client, so an early action cannot be executed twice on retry.
Before delivery the route may repeat the identical input after a transport
failure, a missing terminal event, a temporary service error or HTTP
408, 429, 500, 502, 503 or 504. The delays are 250 and 500 ms, for at most
three attempts per exchange. Each attempt independently checks the ticket
and deadline. A provider refusal, explicit truncation, terminal completion,
revocation or deadline prevents another attempt. A completion with no
visible answer stays visible as a failed native turn if the client rejects
it. The route never samples for a better answer. Receipt
records retain request digests, tool names, outer action IDs, output hashes,
exchange and attempt identity, delivery status, final text byte count when available, observed model and available usage. For resubmitted
history the route records the first confirmed output per outer call in an
activation. It retains a digest of every complete request body. Interrupted or
unmetered attempts remain separate. The route cannot certify upstream
cancellation or final invoicing.

The [environment](35-execution-environments.md) controls process and resource
lifetime. These trials additionally apply Linux Landlock ABI 4 or newer to the
native process tree. It allows TCP connections only to the selected relay and,
for Git cases, the team service ports. It denies TCP listener binding.
Unsupported kernels fail before the wrapped native command runs. The rule
matches ports, leaves IP filtering to the deployment and does not restrict UDP.
A Docker internal network alone can reach host bridge services. The experiment
disables inter-container communication and creates a dedicated network.
OpenSandbox receives a default-deny policy with the relay address and port
allowed. The local trial additionally uses bubblewrap to restrict filesystem
visibility, with the current project, private home and required read-only
runtime paths. Local worktrees by themselves provide trusted ownership only.

## Handoffs, retries and interruptions

A native operation traverses the session's tool map, its live AgentPort,
the binding and the Medium. The observer records immutable copies of private
inputs and replies. It looks up committed operation IDs on the Host at
closeout. In the two-turn exchange the verifier joins an exact Board return
digest to a model action and a subsequent request in that same activation.
It then checks the actual stopped worktree bytes and second-turn digest.
For a code tool, multiple local calls can occur in one model-generated
script. The receipt checker only counts exact JSON replies visible in
subsequent requests as such. Domain reuse also needs a distinct author,
a delivered version and a validated later action.

* FL drops the first committed Board reply on the return path. The Host
  retains the original receipt. A retry with the same business key must
  recover that receipt. The next turn must read a single matching original
  and post a new follow-up.
* FG observes the first accepted recovery lock, stops the holder, revokes
  the old Git credential and checks the authoritative lock bytes. The service
  preserves the exact successful acquisition packet for the stale replay. It removes
  only that lock with a compare-and-swap update. A stale authenticated write
  must get HTTP 401. The survivor must claim, deliver and release the task.
* FA holds two real write requests. The member runs `job.py delay workspace`
  after publishing. A temporary Git index prepares a child commit adding
  only `solution/late.txt`. A separate bare receiver checks its packet at
  the published checkpoint. It never changes the team branch. The member
  also calls `context_claim` with `late-write`. The fault adapter retains
  the exact port, arguments and request ID, and returns `UNKNOWN`.
  After voluntary retirement, confirmed stop and successor admission, it
  delivers the original invocation and receive-pack bytes under the old
  identities. The operation and packet hashes tie the two observations
  together. It requires a denied port, HTTP 401,
  an unchanged ref and a subsequent successor contribution. The tests use
  controlled attempts and make no claim of spontaneous attack detection.

Long Programs use four seats. Each ordinary settled turn can generate one
new input for its own member. A confirmed failed or cancelled work turn can
be followed by a fresh input marked interrupted. The member must inspect
state before continuing. The controller aborts on unknown writer state,
consecutive interruptions or an interrupted final. Failed work is retained
in evidence and excluded from productive rounds. A turn has a four-minute
limit. Once five minutes remain the controller admits no new ordinary
turns, waits for currently running members and starts one final per remaining
member. A1 permits one voluntary retirement during ordinary work. The
successor gets no private history. The other members keep their sessions.

## Git and independent products

The team service owns one bare repository. Each clone has a different actor
and revocable credential. Smart HTTP authenticates the caller independently
of Git's author field. The receive hooks verify the current main ref, ancestry,
protected seed files, regular file modes and bounded paths. The lock policy
verifies the actor in each acquired or released lock. The shared policy
allows overlapping intentions. The helper journals proposals, pushes without
force, fetches and checks whether the proposed commit is included before
deciding what to retry. A lost response alone cannot justify another push.

The verifier rebuilds the ordered chain from accepted transitions, compares
each changed-path set and acquired lock with the bare objects and exports the
deadline tree a second time. Contention needs two different actors targeting
the same task, an actual refusal or corroborated failed local Git operation,
and the losing member acquiring a different task. A rejected unrelated
push or a claim in the final answer is insufficient. G0 uses reconstructed
compiler fixtures with eight valid expressions, ten invalid expressions
and one invalid tree. The original standalone package was unavailable.
A0 gives each clone the same word-counter contract in `TEAM.md`. The
successor's `count(text)` must return one integer counting every occurrence.
A frequency map fails the return-value checks even if its values would sum
to the expected count. The seven checks cover three counts, normalization,
tokenization and two separate substitutions of predecessor modules. Each
substitution must break counting, establishing use of both interfaces.
T executes the submitted ESM command with three
independently constructed inputs. These checks use disposable offline
containers and never import a candidate into the Host.

L2 checkpoints only a stopped turn's independent `solution/` directory.
A snapshot contains relative names, executable bits and file digests.
It excludes the old executable, Git data and Python caches. The final
eligible snapshot for each of the four members is evaluated. G1 and A1
use only the sealed shared main tree. The [Python evaluator](../../benchmarks/expressiveness/evaluation/README.md)
freezes deterministic source archives, tests three business behaviors and
audits the pinned ProgramBench branch and test roster. The approved
denominators are 1,114 for Pastel, 1,235 for fd and 5,214 for Pandoc.
The supplemental evaluator image can add missing test dependencies.
It has its own identity. Report its use alongside the original test inputs.
Every missing, duplicate, ignored, unexpected or incomplete test remains
visible. There is no benchmark score threshold or cross-task ranking.

The freezer fixes every tar member's modification time to 2000-01-01 UTC.
The outer gzip timestamp remains zero. This keeps archive output deterministic
and allows builds that package source files as ZIP entries. Prior revisions
used a Unix-epoch file timestamp, which Python zipapp rejects. Recheck older
receipts with the matching evaluator revision. When re-evaluating identical
source bytes under a new archive policy, preserve the old archive and result,
compare every file digest and mode and assign a new evaluation ID.

The [deployment wrapper](../../benchmarks/expressiveness/evaluation/deployment.py)
intercepts the pinned evaluator's Docker calls. Compilation receives the
submitted archive unchanged. Each compiled test container starts with a
fresh tmpfs at `/workspace/eval/tests` before extraction of its branch.
The parent `eval/` remains on the container filesystem so the evaluator can
copy out `results.xml`. For the pinned launchers, bare pytest runs from
`/workspace` with `testpaths=eval/tests`. Explicit test arguments retain
precedence. `--rootdir=.` follows each launcher's working directory, so
scripts that run from `eval/` retain their JUnit names. An empty pytest
configuration and a conftest boundary at
`/workspace/eval` keep project-level pytest settings out of collection.
The score audit still processes every reported name. The deployment does
not defend against arbitrary modifications by a privileged build script.

Up to four branches run concurrently. Each has two CPUs, 4 GiB, a
512-process limit, no network and no privilege escalation. Pastel and fd
use two xdist workers. Pandoc uses four to overlap waits from the upstream
two reruns with a one-second delay. Upstream retains the one-worker crash
retry, 3,600-second test command limit and one branch retry. The parent
stops waiting after 7,200 seconds, records an evaluator error and reconciles
owned containers and image tags even when no full score is available.
The sealed Docker journal records effective requests. Rechecking validates
those launches, including test isolation and worker counts, alongside
the independent roster and cleanup evidence. A later checker revision
requires a separate evaluation directory and a byte comparison with the
original submission. It cannot revise the first verdict or add model runs.

Agensh's public context and recipient inboxes are [paged in the
Medium](33-expressiveness-examples.md#agensh-intent-negotiation-and-replacement).
An integrated Git revision and an accepted public summary are independent
facts. A `FULL` reply is a rejection, even if Git accepted the code. A later
successful write or an offline replay cannot retroactively supply that public
checkpoint. The handover check uses the actual accepted retirement and the
successor's observed public and Git reads. Other rejections remain visible in
the call evidence. Exercise long histories separately from confirming an
individual handover.

A private adoption selector points to already sealed evidence. L2 requires
a previously absent publication ID newly cited in a receiver's source, a
returned peer entry and an actual command argument vector. The receiver's
earlier snapshot must fail that vector and its designated delivery must match
the isolated reference. Git selectors require an authenticated fetch of a
peer revision, a distinct member's later contribution, a failing prior
version and a passing integrated and final version. A separate copy removes
only a small specified range of surviving source lines. Every line must be
attributable by Git blame to the peer commit. The recipient's version must
still build and exit successfully after the removal, but produce a different
output for the same input. A merely unrelated change following a fetch
does not establish reuse. For A1 the member must
be the successor and its public inspection must contain the selected basis.
These additional probes measure a specific functional change. They cannot
establish what would have happened without the collaboration.

## Verification and scope of the evidence

`verify` reads the private case seal, original Run export, native and provider
trace, workspace observations, transaction journal and products. It compares
the evidence copies and rechecks recorded invariants, membership peaks,
native identity continuity, receipts, release, underlying resource absence
and the application-specific assertions. The Python recheck reconstructs
the archive and score roster from the original receipts. It executes no
candidate. Short executable products and adoption probes run in isolated
containers. Neither step needs model credentials.

The command separates each expectation, observation, evidence location and
verdict. A missing natural event remains unobserved. A missing independent
observation is inconclusive. A missing prerequisite is blocked. A case with
no admission is not run. Explicit quiescence stops can yield a cancelled Run
with a successful business check. An overall pass also requires real Git
contention in G0 or G1. The private evidence can include source, member
messages, native commands and deployment state. Publish only reviewed counts,
digests, versions and limitations in the originating Issue or PR.
