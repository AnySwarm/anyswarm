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

For a trusted local Pi installation, replace `baseUrl` and `apiKey` with a
`piProfile` reference. For example, a deployment can construct this Profile
using an absolute SDK entry point and its trusted Pi agent directory.

```ts
const peer = sessionProfile({
  environment: localWorktree({ root: leaseRoot }),
  settings: {
    backend: 'pi', module: piSdkEntry, model, effort: 'medium',
    workspace: 'tools-only', piProfile: { directory: piAgentDir, provider },
  },
});
```

Use the provider name from the directory's `models.json` and the exact model
ID within that provider. Declare the endpoint as `baseUrl` on the provider or
model. Missing selections and SDK defaults that differ from this declaration
fail with `PI_PROFILE_MISSING`. Only the built-in Worker on a trusted local
environment accepts this option. Remote environments and command overrides
fail with `UNSUPPORTED`. Mixing routes or using a relative directory fails
with `INVALID`. Keep the directory outside member-controlled workspaces.
Pi configuration may contain executable credential helpers. Use this mode only
when the account, SDK, configuration and local processes are trusted.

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
There may be at most 128 declarations, each with a unique ASCII function name starting with a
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
`port.changes(wake, { limit: 1 })` and returns `GAP` for an empty page.
Acknowledgement covers only that proven page from the unread interval.
The adapter emits a private `input` observation with the actual prompt
and projected tools and starts one environment execution.

Before transport encoding, `runSession` constructs one `NativeInput` from the current AgentPort, resolved settings, serialized activation input and authorized tool projection. `ExecutionEnvironment.execute` receives a cloned copy as `SessionIO.start` together with its JSON serialization in `io.input`. `start` is optional on the general lower-level transport contract, but Session Profiles supply it on every invocation. Trusted identity, routing and workspace decorators use `io.start` and preserve it when wrapping the call. They must not recover authority by parsing stdin after another decorator has encoded or staged it. This metadata is trusted in-process deployment context, not a new model tool or a permission granted by the model.

The command receives one `start` JSON line containing the trusted Agent and
Activation references, settings, prompt and tools. A native process initializes
or restores the conversation, then emits exactly one `session` frame. The
Profile verifies backend, nonempty native id, expected resume state and equality
with the previously observed session id. A backend cannot change within a
member session. The built-in Worker additionally fences persisted state by
canonical working directory, model, effort and Agent ownership.

Queue insertion, executor acceptance and native Session receipt are separate boundaries. The Session Executor declares its receipt level as `session`; after validating the first `session` frame, `runSession` calls the scheduler's receipt callback with the exact Activation. The Host records that level and identity independently of diagnostic observations. It does not establish that a provider received a request, that a model read a message, or that a domain effect committed. A Profile requiring a receipt cannot turn a successful executor settlement into successful completion when that receipt is missing. The receipt requirement is captured before dispatch so late completion does not depend on looking up an already released resource.

During the native turn, each declared operation emits a `call` frame. The
Profile invokes the current AgentPort, returns a matching result line, and the
native client presents that value to the model before its next decision. Calls
may therefore alternate with model reasoning several times within one Host
activation. The model chooses this order. The Session line handler admits one frame at a time and rejects reentrant,
late, malformed or out-of-order frames. Domain retrieval implementations can expose their own bounded asynchronous concurrency; that is separate from this transport's frame validation.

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
must be JSON objects. For built-in stream `read` and `append`, specify `stream: true` in the target to inject the fixed topic.
Both operation names reserve the top-level routing field `topic` and reject
conflicting values. A custom Medium with a `read` operation receives the original
argument object by default. For other operations the Medium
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
execution with the shell and patch feature flags off and checks the returned policy.
Writable mode enables native shell and patch inside the supplied environment.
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

For request composition, native completion checks, client-specific
limitations and resume behavior see [Native Agent sessions](34-native-sessions.md).
For allocation states, writer supervision, private storage and disposal see
[Execution environments](35-execution-environments.md).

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

## Tool selection from a policy

A Session Profile may omit its tools when the Program declares them through a Medium. The Host associates the selection with the exact AgentPort. For a fixed deployment list, the executor checks names, destinations and input schemas during preparation. Session projection repeats the check before constructing native input, then filters against current bindings. A missing route fails with UNSUPPORTED. An explicit empty list permits no declared tools. The deployment's approved tool, including any request-key function, supplies the final definition. Plain low-level Programs without a selection retain their configured tools. Authorization is checked again on invocation. An object schema is tool metadata. The Medium still validates domain inputs and injects the trusted caller.

## Application delivery acknowledgements

A trusted adapter provides a recipient-scoped `DeliveryReceipt`. Policy code calls `s.delivery(receipt)` to obtain an opaque token for input. An identical keyed retry may join its existing admission result with this token, including after confirmation. A reserved identity becomes a successful Turn only after queue insertion is confirmed. Concurrent or synchronous reentrant calls share success or rejection. Refunding and unknown reservations reject promptly under their original identity. Reusing the token to start different work conflicts. The Host calls its reserve hook synchronously after admission checks and before dispatch can begin, binding the exact Turn to the selected business prefix. Reliable terminal processing calls `refused` only for definite refusal and `settled` only for a successful matching Turn. Failure, cancellation and unknown outcome retain the Turn in `pendingDeliveries`. The separate `unresolved` array covers Host cleanup, failed refunds and external effects. These callbacks are not native provider observations and do not automatically acknowledge a business mailbox.

The reference Teams workspace consumes its reserved prefix on the exact successful Turn; busy checkpoint input is bound to authenticated `Action.activation` and waits for that Turn as well. Agensh's receipt records admission but its settlement hook deliberately does not consume inbox entries: a validated recipient call or final proves receipt of the prepared group prompt. Tool-result notices separately require the matching native post-emission event and a current notice lease. Neither a prepared response, a revoked route ticket nor an observer log establishes consumption. Unknown external effects and unconsumed prefixes remain available for explicit investigation; this does not add durable recovery of arbitrary in-memory policies.

## Selecting a project

The deployment passes prepared handles in `sessionProfile({environment, settings, workspaces})`. Selection changes the allocation call on that same environment. It leaves session receipts, tools, the grant ceiling and the native `settings.workspace` policy unchanged. The native input contains neither the handle nor its path. Each activation rechecks the directory identity before launching the command. StateStore independently compares the real cwd and thread identity on resume in the member's private HOME. The Host does not redact file contents or shell output that a trusted native tool intentionally reads.
