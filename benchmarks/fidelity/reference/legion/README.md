# Independent Legion reference

`../L.py` imports and executes the pinned upstream checkout. It never imports the
AnySwarm candidate. It requires `LEGION_REF` to identify a clean checkout at
`0a195b7c72e176e56b66aad9544192f91da046db`; an altered or different checkout is
rejected. All mutable state belongs in each protocol packet's scratch `work`.

## Isolated Python dependencies

From the AnySwarm repository root, with Git and uv already available:

```sh
mkdir -p experiments/fidelity/upstream
git clone https://github.com/huggingface/legion.git experiments/fidelity/upstream/legion
git -C experiments/fidelity/upstream/legion checkout --detach 0a195b7c72e176e56b66aad9544192f91da046db
UV_PROJECT_ENVIRONMENT="$PWD/experiments/fidelity/l-env" uv sync --project experiments/fidelity/upstream/legion --extra dev --frozen
export LEGION_REF="$PWD/experiments/fidelity/upstream/legion"
export LEGION_PYTHON="$PWD/experiments/fidelity/l-env/bin/python"
git -C "$LEGION_REF" status --porcelain
```

The last command must produce no output. `uv sync --frozen` installs the original
`uv.lock`, including its pinned msgboard source. The tested interpreter was
Python 3.13.17. These commands do not install Python packages globally or modify
the original checkout. If the checkout already exists, inspect its revision and
cleanliness instead of cloning over it.

The upstream regression check used during reference development was:

```sh
cd "$LEGION_REF"
"$LEGION_PYTHON" -B -m pytest -q tests/test_loop_controller.py tests/test_loop_notices.py tests/test_reconcile.py tests/test_comms.py tests/harbor/test_message_board_hooks.py tests/harbor/test_local_repo.py tests/harbor/test_message_board.py -m 'not live'
```

This passed 189 tests. It is separate evidence from the paired fidelity vectors.

## Native Worker engineering variant

All vectors except `L18/nativeWorkers` use actual original components with
controlled external events. Their `raw.substitutions` or `vector.component`
records identify the substituted Worker, allocation, clock, or task inputs.
`nativeWorkers` additionally executes the original Worker subprocess, Harbor
Trials, exact Pi 1.5.0 CLI, native Pi/OpenAI HTTP transport, portable tool bundle,
Board subprocess and author-specific proxy, and Git HTTP gateway. It needs a
working local Docker daemon with Compose. Check the existing service; the driver
does not install Docker, start a privileged service, or change host settings.

```sh
docker version
docker compose version
docker build -f benchmarks/fidelity/reference/legion/native.Dockerfile -t anyswarm-fidelity-legion-pi:1.5.0 .
```

The Dockerfile installs dependencies only inside the image. It pins the Pi
package version to the version required by the original Legion adapter. The
image ID actually used is retained in raw evidence; a mutable image tag alone
does not identify that artifact. Optionally set `LEGION_NATIVE_IMAGE` to another
locally available image containing that exact Pi version, Python, Git and Bash.
The default image name is an input of the vector.

The native driver binds its controlled model server to the default Docker bridge
IP and routes the original inference gateway to that server. The server returns
only the Bash actions explicitly authored in `vector.input.actions`, with a hard
64-request guard. It does not forward requests or read model credentials. The
Worker's inherited environment excludes token, key, authentication, Codex and
provider base-URL variables. Each Trial has its own container, workspace and Pi
session. A source-generated mention must cause B's actual second turn, which
reads A's Board post and syncs the peer source before B publishes its own patch.
Only after these turns finish does the controlled controller clock move to
`first_turn + 2h`. Actual Worker heartbeats must cross that clock boundary before
liveness or final scheduling resumes. All four native final tool calls must
return, and all four source final states must be `done`.

The native engineering variant substitutes Docker for the original team.yaml's
Podman backend, an owned arithmetic task for ProgramBench, bounded local SSE
responses for Qwen inference, and a clock jump for the two-hour wait. The original
loop intervals, notice/wake rules, final prompt, services, transport and storage
remain in use. Agent timeout/max-turn and container CPU/memory limits are reduced
for this bounded fixture. These substitutions are recorded in raw evidence. It
is not evidence of the untouched Podman/ProgramBench deployment or open-ended
model collaboration. Real model experiments remain a separate gate.

The controlled arithmetic actions have two explicitly recorded soft-instruction
deviations: A publishes before the complete task builds, and the generated
executable imports loose `values.py` instead of a standalone bundle. This
fixture verifies transport and contribution dependence; it does not demonstrate
compliance with those original coding instructions. The connected-component
variant uses the same local task and has the same limitation.

Both output keys are independently measured. `nativeInteraction` covers actual
member requests, the source-generated wake, B's actual received post, and all
four final tool results/states. `nativeDelivery` is marked local: the final Git
tree and files, clean third-workspace rebuild, and removal of A's `values.py`
causing the predefined program to fail. No output is copied from the candidate.

The driver cancels its owned source Worker through `LocalJobsClient.cancel`,
waits for process termination and original Trial/resource cleanup, then stops
its HTTP servers. Do not run two native Legion vectors at once: the upstream
Trial names are derived from `team-4`. No unrelated Docker containers are stopped.
A missing daemon/image is reported as blocked; it is never counted as a pass.

## Protocol invocation

The enclosing fidelity CLI invokes:

```sh
"$LEGION_PYTHON" -B benchmarks/fidelity/reference/L.py < packet.json > result.json
```

`packet.json` contains `id`, `vector`, the vector's exact `input`, a fresh scratch
`work`, `seed`, and `variant`. Use the repository fidelity CLI to create and
retain the complete proof envelope. Original stdout diagnostics are redirected
to stderr; stdout contains only the resulting JSON. Raw requests, source Worker
events, service responses, tool failures, Git operations and cleanup belong in
ignored local evidence and must not be committed.

## Tool behavior and executor admission

`L02/boardBehavior` calls the pinned `message_board.read`, `wait` and `post`
functions against the real msgboard subprocess. It compares the displayed
payload, pagination, per-member unread cursor and activity cursor through the
next read. The fixture covers unread overriding `after`, compact output with
self/reply labels, page limits 100/101 and timeout values 0/25/26. A timeout of
25 is exercised with available unread messages, so the fixture checks acceptance
without waiting 25 seconds. `L06/waitingArrival` separately proves a pending wait
returns after a real post. These checks inspect actual operation results.

`L02/dirtySync` executes the original bundled Git CLI. A dirty tracked edit is
checked with an unchanged remote and a disjoint incoming update. Both refusals
must leave HEAD, index, tracked contents and local remote ref unchanged. A
subsequent explicit commit must allow a clean sync and retain both changes.

`L11/executorRejection` pairs original `prompt_deferred` events with actual
AnySwarm Executor refusals. Four first-turn refusals delay the start clock until
real admission at 600,000 ms. A rejected mention wake refunds its allowance, and
a rejected final prompt leaves another attempt available. The fixture compares
rounds, wake counts, final admission and final completion at seven independent
checkpoints. The candidate retains actual rejected/accepted attempts, worker
entries and its Host Record. It advances the policy clock on `activation.accepted`.
A dispatch attempt alone does not confirm that the Executor accepted the input.

L11 adds direct comparisons through the actual compiled Controller, Store and
worker API for a regular prompt racing wake debounce, a synchronous refusal,
a 101-notice rolling window and an old wake identity outside that window. The
separate `retainedRefusal` vector uses an independent fixed local contract:
an executor that definitely refused must preserve unsent IDs 2 and 3, cadence
and allowance until a successful retry. This is deliberately marked local.
The pinned source's fetched `prompt_deferred` path discards the old wake IDs.
