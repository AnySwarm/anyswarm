# 32. Sessions and execution environments

`@anyswarm/core/sessions` connects an activation-scoped AgentPort to a persistent
native Agent conversation. It exports `sessionProfile`, the session contracts,
and the three supplied environment factories. The Program continues to own
membership, grants, media and completion policy. Deployment selects the native
backend, model route and execution environment independently of that policy.
There is no implicit provider account, model choice or sandbox image.

The implementation is split between `src/sessions/` (Profile and tool
projection), `src/native-sessions/` (genuine client integrations),
`src/environments/` (resource and process lifecycle), and
`src/contracts/session.ts` (their transport contracts). The detailed native
protocol reference is [Native Agent sessions](34-native-sessions.md). The
[Program execution manual](30-swarm-program.md) describes Host admission,
receipts, scheduling and cleanup around these adapters.

## Public setup and deployment choices

A deployment constructs an `ExecutionEnvironment` and passes it to
`sessionProfile({ environment, settings, tools, command?, observe?, stopMs? })`.
It installs the resulting Profile under the Program's chosen profile name in
`createHost`. `settings` is either an explicit object or a trusted function of
the current Agent and Activation. It supplies `backend`, `model`, `effort`,
`baseUrl`, `apiKey` and `workspace`. Optional fields select instructions, an
absolute native executable, an absolute Pi module or private Codex command
capture. The credential should authorize only this deployment's model route;
it is separate from the sandbox management credential and relay token.

`workspace` is `tools-only` or `writable`. Tools-only restricts the native tool
surface for Codex, Pi and DSH; FreeHand rejects it with `UNSUPPORTED`. Writable
permits the client's native coding tools inside the selected environment.
Neither option turns a local worktree into an OS sandbox. The native command,
route, schemas and instructions are trusted deployment inputs.

The default command is the current Node executable running the installed
`native-sessions/worker.js`. Its path is suitable for the local installation.
For a remote image the caller supplies a `SessionCommand` whose absolute
executable and arguments exist inside that image. The supplied images use Node
and `/opt/anyswarm/dist/src/native-sessions/worker.js`. A custom command can
implement the same line protocol and a custom backend string; the built-in
Worker accepts only `codex`, `pi`, `dsh` and `freehand`.

The examples in [the public guide](../en/expressiveness.md) include a complete
runnable two-operation setup. A tool definition has a model-facing name,
description and object-shaped JSON schema plus a trusted target, for example:

```ts
{
  name: 'board_read',
  description: 'Read the shared board.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  target: { medium: 'board', topic: 'state', op: 'read' },
}
```

This maps a domain function to an already bound Medium. It does not create a
binding or grant access. Backend and environment changes need not change this
operation or the Program's collaboration policy.

Profile construction rejects invalid stop bounds and declarations. The default
Profile stop wait is 10,000 ms; the accepted range is 1–120,000 ms. This is a
stop-confirmation bound, not an active-turn duration or model request budget.
There may be
at most 128 declarations, each with a unique ASCII function name starting with a
letter and containing at most 64 letters, digits, underscores or hyphens, a
nonempty description and an object schema. Settings require explicit nonempty
model, effort, route and key. Routes accept HTTP(S), without embedded user
information, query or fragment. These checks establish structure; the native
client and upstream service still determine whether a model/effort combination
is supported.

## From a Host activation to a model turn

The Host allocates the environment's Provider lease and opens the Executor.
`open` stores one member session keyed by Run, Agent id and generation. That
session contains the lease, native thread identity once observed, child handles
created through delegation and activation history. Reopening it conflicts.
`dispatch` accepts only one live turn for this member, matching AgentPort
identities, a previously unseen activation and a non-aborted signal. Accepted
turns initially have status `busy`.

Before each native invocation the adapter obtains the current bindings and
projects the tool declarations. A Medium tool is visible only when a binding
with the configured name grants its exact topic and operation. Delegation tools
are explicitly declared by deployment and are still checked by the Host when
used. A remembered declaration never substitutes for current authorization.

An ordinary input becomes its original string or JSON serialization (`null`
becomes the string `null`). For a change cause the adapter reads one item from
`port.changes(wake, { limit: 1 })`; no item is `GAP`. This is an input selected
from an unread interval, not a claim that the model has examined an entire
Medium. The adapter emits a private `input` observation with the actual prompt
and projected tools and starts one environment execution.

The command receives one `start` JSON line containing the trusted Agent and
Activation references, settings, prompt and tools. A native process initializes
or restores the conversation, then emits exactly one `session` frame. The
Profile verifies backend, nonempty native id, expected resume state and equality
with the previously observed session id. A backend cannot change within a
member session. The built-in Worker additionally fences persisted state by
canonical working directory, model, effort and Agent ownership.

During the native turn, each declared operation emits a `call` frame. The
Profile invokes the current AgentPort, returns a matching result line, and the
native client presents that value to the model before its next decision. Calls
may therefore alternate with model reasoning several times within one Host
activation. The model chooses this order. Native parallel domain requests are
serialized at the adapter boundary; the transport itself rejects reentrant,
late, malformed or out-of-order frames.

After the genuine client reports a completed turn with nonempty assistant text,
the Worker emits `final`. A clean command exit is also required: an environment
`settled` result without a valid final, after a protocol error or after abort is
`failed`. An environment result of `unknown` stays unknown. If a wake supplied
the input, acknowledgement occurs only after this successful settlement, using
that page's read proof and an activation-specific request id. Session final
text is an observation, not an automatic append to a business Medium and not a
business completion decision.

## Tools, authority and retry identity

A Medium target fixes `{ medium, topic, op }` in trusted code. Model arguments
must be JSON objects. For built-in stream `read` and `append`, the projection
injects the fixed topic and rejects a conflicting topic supplied by the model.
For other domain operations the arguments are passed unchanged; the Medium
remains responsible for validating its domain schema, contention rules and
visibility. The Host verifies current activation and binding on every invoke,
including revocation after the initial declaration snapshot.

Delegation targets fix an action and rule, plus a preset for `bind`:

| Action | Model arguments | Host action and result |
| --- | --- | --- |
| `spawn` | `{}` | `port.spawn(rule)`; remembers the child and returns `{ childId }` |
| `bind` | `{ childId }` | Binds a child created through this member session, using the fixed rule/preset and `ifVersion: 0`; returns child id and binding version |
| `startChild` | `{ childId }` | Starts that child under the fixed rule; returns child id and activation id |

An arbitrary child id is denied. The model cannot select a principal, template,
grant preset or control handle through arguments. Host delegation limits still
bound membership and grant authority. The child-handle map lasts for this
in-process member session, not a recovered Host.

Each physical native call has an id scoped to the activation. Reusing that id
with changed intent conflicts. By default, the Host request id is a digest of
the activation id and native call id, so a new native call is a new request.
For a domain mutation that must tolerate a lost reply, deployment can provide
`requestKey(input)`. Its nonempty string produces a stable request id from the
tool name and domain key across turns. Host principal scoping and intent checks
remain in force. The application must choose keys that distinguish actual new
work; identical text is not universally an appropriate key.

Success returns the operation's raw JSON value to the native model. Rejection
returns a public code such as `DENIED`, `CONFLICT` or `UNKNOWN`. The private Host
observation also retains an operation id and effect when available; these are
not automatically fields of the model's success value. In particular an unknown
reply must not be interpreted as proof that a mutation had no effect. Retries
must reuse an appropriate request identity or inspect the domain state.

## Native clients and what the model actually sees

| Backend | Native integration | In-turn domain operation | Continuation |
| --- | --- | --- | --- |
| Codex | App-server JSON-RPC, experimental dynamic tools | Dynamic call arrives as `item/tool/call` and is forwarded through the activation's AgentPort | Persistent native thread with `thread/start` / `thread/resume` |
| Pi | Installed Pi SDK `createAgentSession` | Custom tool execute callback returns a JSON text result | Private SessionManager file |
| DSH | ACP v1 subprocess with an activation-local MCP server | Native MCP tool call through the authenticated broker | ACP `session/new` / `session/resume` and recorded id |
| FreeHand | ACP v1 subprocess and native bash-driven loop | Model executes `freehand mcp call anyswarm TOOL_NAME JSON` from bash | ACP `session/new` / `session/load` and a fresh MCP binding |

Codex creates private configuration for exactly one Responses provider,
explicit model and effort, and zero native request/stream retries. Project
instruction discovery, Web search, native Agent creation (`agents.enabled=false`),
multi-Agent feature flags, plugins and ancillary interactive tools are disabled.
A new thread disables provider model fallback. Tools-only requests read-only
execution with shell and patch disabled and checks the returned policy;
writable enables native shell and patch inside the supplied environment.
Approval requests are declined, permission requests grant nothing, and tool
requests must match the active native thread and turn.

The Codex model's provider request is not necessarily a flat `tools` array.
With the observed GPT-6.1 Sol client, declarations are carried in
`input` as `additional_tools`, under the `functions` namespace. The client
advertises custom `exec` and `wait`; `exec` describes the declared functions as
JavaScript `tools.NAME(...)` methods. A model can call custom `functions.exec`
with `text(await tools.board_read({}))`. The code tool returns content blocks,
including its execution banner and the JSON result, before the next model
request. This is native Codex behavior, not a second Host authority interface.
The app-server still delivers the selected declared operation to the same
`item/tool/call` handler. Consumers inspecting route records must examine this
actual declaration path rather than assume every backend emits OpenAI function
calls in the same envelope.

Pi registers one explicit Responses provider without remote model discovery,
user models, extensions, skills, prompt files or project Agent files. It checks
selected provider/model, effort and restored session id before prompting.
Compaction stays enabled and native retries are disabled. Tools-only activates
only declared custom functions; writable adds native read, bash, edit and write.
The provider's 200,000 context and 32,768 output token settings are route
metadata, not an experiment request budget.

DSH writes a fresh private profile selecting the exact route and native Pi-AI
provider. It disables subagent controls, workflow, Web, skill/project instruction
discovery and retry policy. Tools-only also disables native filesystem, shell,
jobs, todo and goal tools. Writable retains coding tools. ACP selects and checks
the requested effort before prompting; native permission requests are cancelled.

FreeHand keeps its bash-driven loop and uses explicit API-key authentication,
Responses route, model and effort, without title requests, turn-count limits or
native retries. Its private instructions explain MCP inspection/calling and
forbid native subagent/team or extra model processes. These are instructions,
not OS enforcement. Because its model needs bash to reach MCP, tools-only is
unsupported. The MCP broker checks its activation token, exposes current
declarations, serializes Host calls and rejects unknown operations. Duplicate
MCP request ids replay the same intent; changed intent conflicts. Shutdown
fences the broker, closes sockets and removes its temporary directory.

Native state lives under the lease-private HOME at
`.anyswarm-native/<digest of Run, Agent id and generation>`. `state.json` is
atomically replaced and records owner, canonical project directory, backend,
model, effort and native session id; Pi also records its private session file.
Restoring mismatched state fails rather than copying a conversation or selecting
a replacement model. A replacement Agent starts a new identity and conversation,
even if it reads the same public workspace. Source configuration proves the
requested route. Private proxy records and native session/tool events establish
what was actually sent or observed; a model name in a config alone does not
prove upstream execution by that model.

## Local worktrees and process ownership

`localWorktree({ root, repository?, revision?, projectsRoot?, user?, maxBytes?,
stopMs? })` provides a trusted local environment. Its absolute root is a private
lease registry. With a repository it resolves the requested commit (default
`HEAD`) and creates an independent detached Git worktree per lease. Otherwise
it creates an empty project directory. A separate HOME is retained across
activations. A detached worktree is not an independent Git clone: shared Git
metadata and the host filesystem remain accessible. This adapter provides
neither filesystem nor network confinement.

`projectsRoot` can separate project placement from the private registry, as used
by the sandbox relay. Optional positive uid/gid values run native commands as
that OS identity while the trusted supervisor retains its own identity. The
translator passes the command's explicit environment, PATH and private HOME;
it does not inherit the operator's full environment. Executables must be
absolute paths and arguments/environment cannot contain NUL. Execution is
single-flight and rejected after retirement or during stop.

Each invocation runs through the supervised process Executor and a trusted
command translator. Only that translator receives its transport port. It
forwards one native stdout line at a time and passes matching reply strings to
the native process; stderr is discarded there. The environment waits for
execution settlement and confirms process stop before returning `settled` or
`failed`. Cancellation, interrupted transport or failed stop can return
`unknown`. Default transport output bound is 16 MiB, forwarding has a 1,024-call
bound per execution, and local stop wait defaults to 2,500 ms. These are
transport bounds, not provider-request accounting.

Stopping aborts the current invocation, waits within the local stop bound and
asks the directory Provider to stop its writers. Concurrent stops share one
operation. Release retires the lease, requires positive writer-stop proof,
removes any linked Git worktree, removes the separate project parent when used,
and then releases the base lease. A cleanup failure returns `unknown` and
retains the unresolved ownership record. It does not silently count as released.

## Docker and OpenSandbox resources

Both remote environments persist a private `environment.json` under their
absolute root. The root must be owned by the current OS user, canonical and
mode 0700. The registry records deployment id, driver/configuration fingerprint,
Agent ownership, allocation request, relay token, resource identity and state
(`creating`, `active`, `deleting`, `released`). Atomic mode-0600 replacement
persists each transition. A changed driver/configuration conflicts with an
existing registry. This file contains credentials and is not public evidence.

Allocation first records ownership and intent, finds resources by the derived
identity, rejects ambiguity, and creates only when none exists. It verifies the
resource, polls authenticated relay health and initializes the relay with the
Agent/allocation request before recording `active`. Default startup wait is
30 seconds with 100-ms retries. A failed create/readiness attempt can leave a
creating record or external resource; `find` can reconcile it, and cleanup must
still inspect/remove it. An exception is not proof that no resource was created.

Docker uses one container per member, `--pull=never`, an explicitly available
image and an internal Docker network. It accepts no host network or host mounts.
By default it creates and labels its own internal network; an explicitly chosen
network must already exist and be internal. Containers have a read-only root,
bounded tmpfs project/registry/tmp directories, init, no-new-privileges and a
restricted capability set for the root supervisor. Native commands run as UID
1000. Default limits are 2 CPUs, 4 GiB-style Docker memory (`4g`) and 256 PIDs.
The relay is reached on its container address at port 49321 by default. Labels
and exact resource ids fence verification and removal. The adapter removes its
own empty labelled network after container removal; it leaves an explicitly
provided network to its owner.

OpenSandbox uses its HTTP API directly, without a separately installed SDK.
The management endpoint must be HTTPS or loopback HTTP; optional API credentials
stay in management requests. It creates the selected image with explicit relay
entrypoint, ownership metadata, resources and network policy. Defaults are
2,000 millicores, 4 GiB, a 7,200-second resource timeout and deny-all egress.
Callers must explicitly arrange any permitted model-route access. The timeout
range is 60–86,400 seconds. The adapter obtains the authenticated server-proxy
endpoint and rejects a proxy URL outside the configured server origin and
sandbox path. Ownership metadata fences lookup and deletion. Release waits for
GET to return 404; acceptance of DELETE alone is not a release observation.

## Relay protocol, stopped files and cleanup

A sandbox's root relay keeps its management token private, erases it from the
child environment and runs a local worktree supervisor with native UID 1000.
Every HTTP request must authenticate with the token. `/init` is idempotent only
for the same Agent/allocation intent. `/execute` admits one invocation and
streams numbered lines. Each reply is matched by execution id and sequence via
`/reply`; duplicate or stale replies conflict. Disconnecting the execution
stream aborts the command. The remote adapter bounds stream bytes at 16 MiB,
checks frame ordering and treats an unterminated stream as unknown.

`/stop` aborts execution and confirms writer stop. Remote stop defaults to
5,000 ms and never sends a delayed stop after its verification timeout. A
missing resource is already stopped; an unreachable or merely owned resource
without live relay proof is unknown. Remote execution errors attempt stop and
return `failed` only on positive stop, otherwise `unknown`. The native RPC
transport also closes stdin, waits and escalates to KILL after 1.5 seconds;
that attempt does not replace the enclosing environment's process-tree proof.

`readFile(lease, relativePath, maxBytes)` is a stopped-resource operation.
Adapters reject active execution and require writer-stop confirmation. Paths
cannot be absolute or contain empty, dot or parent components. The local reader
rejects symlinks, nonregular files and multiple hard links, enforces a positive
bound up to 16 MiB and compares file identity, size and modification time around
the read. The remote relay applies the same reader, and the Host bounds response
bytes again. Collect files before release, without importing candidate modules
into the Host. Independent execution checks belong in a suitable isolated
environment.

Remote release records `deleting`, removes the whole owned container/sandbox
(even if its relay is unavailable), verifies absence, clears the relay token and
records `released`. Failed or ambiguous deletion returns unknown and leaves the
record available for reconciliation. Stop and release are separate facts. A
business result, a native final message or an empty schedule proves neither.
The Profile's bounded `stop` removes its member state only after the environment
confirms stopped; the Host's cleanup then owns lease release as described in
chapter 30.

## Evidence and current boundaries

`observe` receives cloned private session inputs, native frames, call arguments,
results and final text. Environment observations contain resource identities
and allocation/stop/release kinds without endpoint credentials. Native effect
events normally contain statuses and digests rather than shell output.
`captureCommands` deliberately adds bounded Codex command strings and exit codes;
key redaction does not make arbitrary command arguments safe to publish. Keep
all these detailed records private and publish only reviewed derived evidence.

Session Profiles advertise bounded stop and mark their Executor nonrecoverable.
Persistent native context within one live member is supported; automatic durable
Host replay of a native turn is not. An external request with unknown outcome
may still have incurred billing. Gateway/proxy accounting covers participating
traffic only; native writable tools can produce external effects outside Medium
receipts unless the environment independently confines them.

Controlled Worker tests establish protocol, grants, stale declarations, restored
ownership, cancellation and cleanup behavior. Installed genuine-client loopback
checks additionally establish actual client/tool compatibility and restored
context without remote inference. The exact-model offline rehearsal confirms
Codex Sol's code-tool envelope through the real Programs and environments.
These are scripted protocol checks, not evidence of model-led coordination,
research quality or robustness over an hour. Registered real-model experiments
must separately retain actual request evidence, domain assertions, candidate
artifacts, resource proof and the exact implementation/archive identities.
