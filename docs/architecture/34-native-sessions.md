# 34. Native Agent sessions

The [Darwin deployment](38-live-control.md#controlled-codex-on-macos) replaces the nested Node worker with a supervised stdio client. The Host supplies the project association to StateStore, while the actual Codex cwd and HOME are private. The authenticated account path is referenced in place for signed-in calls. The separate loopback API route uses a private proxy token. Both disable Shell and native patch tools, restrict dynamic calls to declared names and bind thread, activation and turn identities. The local route still checks account type and declines approvals. Member state survives activations until release.

The native session Worker accepts one activation over a private JSON line
protocol. Deployment chooses Codex, Pi, DSH or FreeHand. The surrounding
ExecutionEnvironment owns the lease, working directory, process tree, isolation
and shutdown proof. Each invocation starts a new Worker process in the same
lease-private project with the same private HOME. The native client restores one
conversation for that Agent and performs one activation. A new Agent gets a new
conversation even when it takes over the same public task.

## Input, ownership and persistent state

The first line is a `NativeInput` with `type: start`, the Host-selected Agent and
activation references, prompt, tool declarations and explicit `NativeSettings`.
The settings choose backend, model, reasoning effort, Responses base URL,
activation credential, workspace policy, optional native executable and optional
Pi SDK module. Native executable and module overrides must be absolute paths.
The default paths point into the explicit native-client image. Missing clients
fail with `UNAVAILABLE`; the Worker does not select a different backend or read
an operator's model account.

Validation checks the Agent and activation belong to the same Run, positive
integer generations, nonempty identities, model and effort, a credential, a
supported workspace policy, and an HTTP(S) endpoint without user information,
query or fragment. At most 128 tool declarations have unique function names,
descriptions and object-shaped JSON schemas. Deployment still owns the trust of
an explicitly supplied executable, module, route and schema.

The Worker uses a private directory under
`HOME/.anyswarm-native/<digest of Run, Agent id and generation>`. The persisted
state contains that ownership digest, canonical project directory, backend,
model, effort and native session identity. Pi additionally stores its session
file. Every restore checks ownership, project, backend, model and effort before
running a turn. Pi's recorded file must stay inside its native session directory.
A state update writes a private replacement file and renames it into place.
The directory also holds the native client's config and history. Its lifetime is
the lease's private home; neither the public output nor a source submission
should contain it. A deployment that preserves this directory must protect its
provider history and activation-scoped credentials separately.

## Host protocol and actual tools

After native initialization the Worker emits exactly one `session` frame with
backend, native session id and whether it resumed. A model-originated domain
tool emits a `call` frame containing a Worker-generated call id, declared name
and JSON arguments. It waits for a matching `result` frame. The Host supplies
that result by calling the current AgentPort. Success carries a JSON value;
rejection carries a public code such as `DENIED`. The Worker returns the result
to the native client inside the same model turn. Native parallel calls are
serialized before they cross the Host protocol.

Tool declarations describe what the model can try. They do not grant
permissions. The Host rechecks the current activation and binding on every
operation. In particular Codex can retain an old declaration in resumed history.
The Worker rejects a name absent from this activation's declaration, and a
still-declared operation can independently be rejected by the Host after
revocation. No tool payload selects the trusted principal or supplies a Host
control handle. Declared delegation tools can only reach the already bounded
AgentPort delegation operations chosen by the deployment.

The Worker emits sanitized native lifecycle and effect events. These include
native turn or tool-call identities, statuses and content digests. They exclude
raw provider errors, credentials, private prompt text and native shell output.
The Host can retain private call evidence and model proxy records separately.
A `final` frame contains native assistant text and is emitted only after native
turn completion. Text resembling a Host command remains plain output. A
`native.failure` event reports a limited error code and the Worker exits with
status 1. Output alone does not establish business completion or cleanup.

## Codex

The adapter writes a private TOML configuration with the requested model,
reasoning effort and exactly one provider named `anyswarm`. It names the supplied
Responses endpoint for a private lease. A shared lease uses a one-turn loopback
route described below. The Codex child gets only the credential for its selected
route. Both Codex and ACP RPC children inherit the approved TMPDIR on every
launch, including resume, along with their explicit private environment. Model/provider retries are disabled. Web search
is disabled. The adapter starts the configured Codex executable in app-server
mode, initializes the experimental dynamic-tool capability and starts or resumes
a persistent thread. New threads receive the declared dynamic functions.
The pinned app-server exposes dynamic tool registration on thread creation.
A resumed thread may still advertise an old operation and may lack a newly
granted one. The activation projection and the live AgentPort reject stale
access. Use stable tool names for a continuing Codex thread. A new member
starts with a new tool declaration and private history.

Thread creation disables provider model fallback. It supplies the canonical
project directory, model, provider, optional deployment instructions and
`approvalPolicy: never`. Tools-only mode requests read-only execution and
sets the shell and patch feature flags to false. The code-tool profile
may still describe an `apply_patch` helper. Native mutation would violate the
read-only policy, and the passive Board checker rejects any observed native
file or command effect. The session configuration disables native team
creation at process startup with `agents.enabled=false`. Writable mode requests full native execution
inside the deployment-provided environment. The native setting does not itself
provide OS isolation. Multi-Agent, plugins and remote-plugin features are
disabled in both modes. Returned read-only policy and restored thread identity
are checked before emitting the session frame.

A tool server request must carry the active thread and turn. Calls are bound to
the activation and native call identity. Explicit approval requests are declined;
permission requests return an empty permission set. Unknown server requests are
rejected. A turn can finish before the start response arrives, so the adapter
retains the first observed turn identity and checks it against the response.
Only a matching `turn/completed` with status `completed` and a nonempty final
assistant message settles successfully. Commentary and other threads cannot
supply the final result.

## Pi

The adapter dynamically imports the explicitly installed Pi SDK. Its
ModelRuntime has a private auth location, no user models file and network model
catalog discovery disabled. It registers one explicit Responses provider and
selects the exact requested model and thinking level. A fallback notice,
different model/provider, changed thinking level or mismatched restored session
fails before prompting. The explicit route declares a 200,000-token context and
32,768-token per-response maximum. These are native route defaults, not a request
count or work-window budget.

A custom ResourceLoader supplies no discovered extensions, skills, prompts,
context files or themes. Optional deployment instructions replace the system
prompt; absent instructions allow Pi's native default prompt. Each custom tool
uses the supplied schema and forwards to the Host protocol. Tools-only mode
activates only these declared tools. Writable mode additionally activates Pi's
native read, bash, edit and write tools. The private SessionManager creates or
opens the recorded file. Native retries are disabled and normal compaction is
enabled. The current prompt must produce a fresh assistant message whose last
stop reason is `stop`. A final `error`, `aborted`, `length`, tool-only or missing
message rejects the turn even if Pi exposes an older assistant answer. Native
compaction can recover from an earlier failure and produce that fresh final
message. The adapter awaits `session.prompt`, checks this completion and final
assistant text, then disposes the SDK session after the turn. The private session file is the
source of restored context.

## DSH and FreeHand through ACP

Both adapters use ACP v1 over a supervised native subprocess. A private MCP
broker runs for this activation. The native client receives one standard stdio
MCP declaration named `anyswarm`. Its Node MCP process connects to a private
Unix socket with an unpredictable activation token. The broker supports
initialize, ping, tools/list and tools/call. It exposes only the current tool
declarations, forwards known calls to the Host and returns structured rejection
content for unknown tools. Duplicate request ids on one connection replay the
same result; changed intent under an existing id conflicts. The broker fences
calls at shutdown, closes connections and removes its private temporary socket
directory. The deployment's process supervisor still owns descendant cleanup
when the Worker is interrupted or crashes.

DSH uses a fresh private ACP profile over its shipped base. The profile chooses
the supplied Responses endpoint and credential through the native Pi-AI route.
It sets the requested model, disables native subagent controls, workflow, Web,
user project instructions, skill discovery and retry policy. Tools-only mode
also disables native filesystem, shell, jobs, todo and goal tool rows. Writable
mode retains the native coding tools. Telemetry is disabled and the permission
mode is full access within the deployment-provided environment. Optional
instructions become the profile persona. ACP session creation or resume receives
the canonical workspace and fresh MCP declaration. The adapter selects and
verifies the requested reasoning effort through the standard configuration
option before prompting. Native permission requests are cancelled. The native
session id and completed prompt response establish successful settlement.

FreeHand preserves its native bash-driven agent loop. It writes a private
configuration selecting API-key auth, no turn-count limit, no title requests and
no request/stream retries. The command names the exact Responses provider,
model, endpoint, key environment variable and effort. The private global
instructions contain optional deployment instructions followed by this complete
repository-owned text and the current tool declaration JSON.

```text
The AnySwarm tools for this activation are available through the ACP MCP server named anyswarm.
Use `freehand mcp tools anyswarm --json` to inspect their schemas.
Call a tool with `freehand mcp call anyswarm TOOL_NAME '{"key":"value"}'` from your native bash tool.
Tool results return immediately. Choose the next action yourself. Do not use native subagent or team facilities or launch additional model processes. Use declared AnySwarm tools for permitted membership actions.
The configured FreeHand executable is <JSON string of the configured executable>.
Use that absolute executable path if your login shell does not preserve PATH.
Declared tools for this activation follow.
```

In shared mode the two lines naming the absolute executable and its fallback become one line, `If freehand is absent from PATH, use "$ANYSWARM_FREEHAND" as the executable.` The ACP launcher sets this child variable to the configured binary or `/opt/freehand/bin/freehand`. The native shell resolves it locally.

FreeHand reaches these MCP tools by choosing and executing the documented shell
command. The broker still forwards each call through the activation's Host
port. A later model request receives the native bash result. This route cannot
provide a model tool roster containing only the declared domain functions, so
FreeHand rejects tools-only mode with `UNSUPPORTED` before starting the native
client. Its writable mode depends on OS confinement supplied by the environment.
ACP session/load restores the recorded native id and reconnects the current MCP
binding. Only an `end_turn` result with nonempty assistant text emits final.

Both ACP clients can stream progress and answer text as
`agent_message_chunk` notifications. A new `tool_call` clears any
provisional text. The adapter concatenates the assistant chunks after
the last tool starts. Status-only tool updates and thought chunks do
not change that answer. If a tool is followed by no answer, an earlier
progress update cannot complete the activation. This distinction matters
for consumers expecting a bare digest, number or structured response.

## Failure, cancellation and verification

Malformed JSON frames, wrong ownership, unsupported settings, unavailable native
clients, wrong native session identity and incomplete turns fail explicitly.
The Worker never guesses a replacement model, copies another conversation or
infers successful effects from the final text. An unknown external model outcome
can still have incurred billing and must not be represented as a confirmed
unbilled request. The native adapters do not participate in automatic durable
Host replay.

The transport reserves stdout for protocol frames. Native stderr is consumed
without adding raw text to public output. Closing a normal native subprocess
ends its input, waits for exit and escalates to KILL after 1.5 seconds. This is a
local transport cleanup attempt. The environment separately establishes that
all writers of the lease stopped before resource release. Killing the Worker or
losing its parent must trigger that environment's descendant cleanup.

The regular Worker tests use controlled native protocol executables and verify
in-turn results, denied calls, stale declarations, state ownership and explicit
failure. The opt-in local `loopback` program drives installed genuine clients
against a deterministic Responses endpoint. It verifies requested model and
effort, actual tool roundtrips, two native activations, restored native identity
and first-turn context in the next request. These checks make no remote model
request and establish protocol behavior only. Real-model acceptance and business
results require the separate registered Expressiveness runs.

The optional image builder pins the native clients and FreeHand source. It takes
one candidate archive, installs only its package metadata and runtime source
output, and records the archive hash and source commit. Examples, tests,
experiment plans and task answers do not enter the Worker image. Deployment
selects resource isolation and task-specific reference materials separately.

The native roundtrip preflight deliberately emits a progress message
before each ACP tool request and requires the exact digest in the final
answer. It exercises the real client against scripted Responses data.
The regression also sends a tool followed only by `end_turn` and requires
failure. Neither test requires model credentials.

### Shared project visibility in Pi

Pi can add an absolute cwd section and documentation paths after the Host has assembled NativeInput. For shared commands the local adapter sets ANYSWARM_SHARED_CWD=1, including inside the Docker relay. The Pi worker installs an outbound payload hook on its own freshly created runtime for both stream methods. It applies any existing hook first, then projects literal cwd, private HOME and the Pi module package root to relative or symbolic values in serialized request strings. The effective account home comes from the OS user record, independently of the lease HOME. A shell lookup such as `command -v npm` can expose this prefix. The worker substitutes `[account]` for it after matching more specific prefixes first. Only absolute prefixes longer than the filesystem root qualify. A numeric container user without a user record has no extra account prefix. Missing stream methods fail closed before the turn. Private leases keep the original client behavior. Session state, file operations and cwd identity still use the real paths.

The [loopback check](../../test/cutover/native-sessions/loopback.ts) exercises the installed client through a local Responses receiver across a tool reply and resumed turn. It checks the body separately from authentication headers. This projection covers known literal prefixes in the Pi worker. It cannot conceal arbitrary content that trusted shell tools choose to read, encoded values or other independently supplied native clients. Keep credentials out of project files and review provider-bound inputs for other deployments.

### Shared Codex Responses transport

For explicit Responses requests from Codex, DSH and FreeHand, ANYSWARM_SHARED_CWD=1 opens a loopback HTTP listener before starting app-server or ACP. Private launches retain their direct upstream route. For ACP, acpTurn substitutes the listener URL and one-turn token in a copy of the settings before building the DSH profile or FreeHand command. The real cwd reaches session/new, session/resume or session/load so native file operations and state validation still use the same directory. Each activation creates a fresh route, including on resume. Every request passes through it after the client adds cwd, tool results and history. A route failure never falls back to direct forwarding. The adapter closes the listener in finally even on setup failure. Only the child gets a fresh random bearer for this activation. The real provider credential stays with the worker. The listener accepts uncompressed JSON POST /responses up to 16 MiB with the matching bearer and model. It applies the same path projection as Pi after the client assembles context, including tools and replayed turns, and replaces the temporary bearer with `[credential]`. It forwards the body to the configured base URL plus /responses with fixed headers and no redirects. The reply streams back with upstream status and content type. Disconnect aborts upstream I/O. Malformed requests and mismatched models fail before forwarding. RPC completion or failure closes the listener and all connections. This route supports the explicit HTTP Responses client only. It does not proxy other endpoints, implement login or guarantee that arbitrary encoded shell content is safe.

### Linux project-only local Gateway

The opt-in path in [project-permissions](../../src/native-sessions/project-permissions.ts) supports the native Linux x64 Codex 0.180.0 executable with SHA-256 `046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b`. The protocol exposes a profile ID and a legacy sandbox summary. The read semantics therefore depend on this particular client. A wrapper, an older release or any changed build fails the hash check before app-server launch. The trusted Host must protect the installation, workspace binding, Gateway, account and OS throughout execution. Use dedicated private state outside the project. Place projects and private directories under /tmp or below a user directory in /home. Keep secrets, hard links to private content and private mounts out of the authorized tree. This is a restriction on native shell tools. The app-server itself still runs as a trusted process.

1. Each activation checks the actual cwd against the Host authorization. It rejects overlapping account, control, lease home and runtime files, a project .codex or .agents directory, dynamic tools and unsupported deployments. The dedicated account has mode 0700 and a regular config.toml. App-server starts in private state with system PATH. The worker supplies a fresh named policy through session flags. It also sets a single session-only `projects` entry for the exact Host-authorized canonical cwd with `trust_level="untrusted"`. The pinned client can otherwise persist a trusted Git project entry in config.toml during writable thread creation. Project trust governs configuration discovery. The separate named policy governs shell file access. It grants read access to the client's Linux `:minimal` runtime and the two exact executable files (Node and Codex). Only `:project_roots` receives the requested read or write grant. Shell inheritance, login shell and snapshots are off. The shell gets the Node directory and system PATH. The profile has no parent, network grant, supplemental root or credential grant.
2. Before starting or resuming a thread, the worker checks the selected Gateway and reads the effective project config including layers. It permits empty system config, session flags and a dedicated user config containing only model selection and one matching Responses provider. Only name, base_url, wire_api and an optional native experimental_bearer_token are accepted in that provider. The target must be a numeric IPv4 loopback URL ending in /v1. The app-server receives the worker's fresh loopback route as a startup override. The target comes from the trusted user layer. The effective provider URL must match the override. No direct retry is available. The worker compares the full normalized profile, shell environment, web, MCP, document and feature settings. A fresh skills listing must have no enabled entries or discovery errors. The six built-in skills are explicitly disabled.
3. Each activation uses the same named profile for thread/start or thread/resume and turn/start. The worker verifies thread identity on resume, provider, model, cwd, the sole runtime root, absence of instruction sources, active profile with no inheritance, approval policy never and reviewer user. The existing sandbox, network and temporary-directory checks still apply. Both config reads must show exactly one sessionFlags layer and the identical sole untrusted project entry in that layer and in the effective config. A projects entry in any other layer, even one with the same value, fails admission. Before state save and dispatch, the second read must match the entire first effective configuration and layer list, including versions. The comparison uses the two decoded responses in memory. No account metadata is repaired or removed. This check runs afresh for every activation, including resume. Codex gives no separate resolved read set in the turn response. Each activation opens one turn. Steering uses its existing thread and turn fence.
4. The listener accepts requests only after admission with the per-activation route header, exact model and exactly the function tools exec_command and write_stdin. This checks each full request including follow-ups before forwarding. The standard size, redirect, cancellation and projection rules above apply. Projection also replaces the account and executable paths. Only the original Authorization header can carry native Gateway authentication upstream. The private route header is dropped. No project or model field selects a URL. Bad payloads fail locally. Native client retries remain behind the same checks and the existing activation timeout. Cancellation or completion closes the route and native transport. Only checked sessions emit native.permissions with projectOnly true. A failed admission can appear as MEMBER_FAILED in the live view.

The [offline probe](../../test/cutover/swarm-control/project-probe.mjs) takes an installed CLI file and the native executable as arguments. Run it in a fresh Linux user and network namespace with only loopback up. It uses synthetic state, a keyless Responses receiver and actual shell calls on initial and resumed turns. It does not verify a real account, other client builds or arbitrary third-party tools.
