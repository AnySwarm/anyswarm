# 26. Local SuperAgent example

The [example](../../examples/superagent/README.md) owns the business
conversation, event, dispatch and reply protocol. It uses the public Pi
Runtime, Sandbox, input and file interfaces. Its state is independent of the
Runtime allocation ledger.

## Control and state

`node cli.mjs serve STATE PROJECT FILE.md...` checks a private,
user-owned state directory. Linux `flock` keeps one writer for that state and
holds its lock across exec. The writer starts a local Unix socket beneath that
directory. The same CLI submits JSON events, retrieves status, acknowledges
an unknown outcome and requests graceful stop. When the socket is absent,
status can open the database read-only. A system service manager can keep the
process running while the submitting CLI exits.

Submissions include an ID and bounded text, with optional conversation
name, allowlisted relative Markdown path and timestamp in milliseconds. The
database transaction records the event and initial session scope. A session's
file scope is fixed. Duplicate content with the same ID returns the stored
status; a different payload with that ID is rejected. The daemon accepts up
to 128 unfinished events. It arms a timer for the next future event.

`state.db` uses SQLite WAL and FULL synchronization. `inbox` records the
original event fingerprint, scheduling state, route, result and outbox
receipt. `sessions` binds a stable name to its file scope and last verified
artifact. `instances` tracks the separately identified Router and Worker
Runtimes, along with callback and cleanup evidence. `shutdown` records the
last close receipt.

## Route, work and deliver

The dispatcher serializes Router input. It starts at most two Worker tasks
at once and preserves exclusive use of each session. It gives the Router a
new event or a recorded Worker result. The Router is a dedicated read-only Pi
Agent. It proposes work, a response or a question that waits for a follow-up
event. Unaddressed events carry at most 32 eligible existing sessions. The
host records the owning Runtime and request ID before dispatching a model
input. It validates the chosen identity and file scope before recording the route.
The [prompt chapter](08-prompts.md#local-superagent-example) specifies the
model input.

The Host checks the current allowlist before every Worker execution, including
queued work after restart and retained Workers. A Worker initially receives
the single allowlisted Markdown file. A live
Worker Session can take later turns in the same conversation. To make room
for queued work, the host may retire an idle Worker with a cleanup receipt.
A later Worker for the same conversation starts from the last verified
artifact. Only live retained Workers keep their full Pi context. Each Pi
Runtime allows 80 upstream attempts for its model alias, limits output to
3,072 tokens and sets a 90-second upstream timeout. The host allows up to 180
seconds for a submitted turn, including tool calls.

The Worker settles and the host snapshots the same path with a 128 KiB
limit. It publishes an exclusive artifact named after the event and verifies
the bytes and SHA-256. This checks the capture and publication. Business
acceptance is performed separately against the intended edit. The host
records the artifact and completion together, then sends the Worker result to
the Router to draft a reply. It persists that reply before publishing the
stable reply file. Publication synchronizes data and its parent directory.
An identical already-published reply is treated as the same delivery; a
different file at that path keeps the reply pending.

## Stop and recover

Stop fences new events, stops the timer, allows in-flight turns to reach their
bounded result and then closes the Router and retained Workers. The final
receipt includes cleanup independently of delivery. The local stop request
waits for that receipt across the SDK shutdown stages. A cleanup-pending
instance continues to count against the allocation limit.

After a crash, events previously routing, drafting a reply or running become unknown. Ready
work, future reminders, completed work awaiting a Router response, and
already prepared replies retain their prior state. An unknown event blocks
later work for that conversation until locally acknowledged. It retains its
original execution identity. The acknowledgement records the unresolved
outcome and admits later work.

When started with a base callback port, the daemon uses one fixed callback for
the Router and two for Workers and enables the public durable Runtime
contract. The state directory determines the application deployment identity. The SDK
checks the original endpoint and Runtime settings during recovery. A replacement daemon verifies ownership through
`recoverRuntime` in cleanup-only mode, attempts closure, and retains any
pending receipt. Instances blocked on cleanup keep capacity reserved. Input
is never resubmitted by recovery. A changed config, different Linux boot, or
missing durable callback can leave cleanup pending. See
[Runtime recovery](24-runtime-recovery.md) for those constraints.
