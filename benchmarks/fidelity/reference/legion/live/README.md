# Legion source live variant

This launcher imports the pinned upstream Legion `Spec`, `compile_spec`, Controller API,
Store, reconciliation and `LocalJobsClient`. The original Harbor worker runs native Pi
1.5.0 in four separate Docker containers. Original `local_workspace.*` and
`message_board.post/read/wait` tools, shared empty main, prompts, mention/thread wake
rules and normal 20 minute interval remain in use. No candidate SDK is imported.
`controlled.py` supplies deterministic Responses replies only for `rehearse`; it is
never used by `run`.

Explicit deviations from original `team.yaml` are Docker/local jobs instead of
Podman/Hub jobs; Pastel instead of rumdl; hosted `gpt-6.1-sol` medium Responses instead
of Qwen3.5-9B; 50 minutes from first real turn plus up to 10 minutes final instead
of 2 hours plus 20 minutes. The hosted route has no Hub model revision. Context
200,000 and output 32,768 are configured metadata, not independently established
provider capabilities. The upstream 30 minute turn timeout and normal 20 minute
prompt interval remain. Controller heartbeats/flush are shortened to 0.2 seconds.
This is a source configuration variant, not original-default full-stack evidence.

The task preflight hashes all instruction, evaluator and eleven archive files
against `task-identity.json` and checks the pre-existing original/HF comparison.
Only the public instruction, a local image/Compose adapter and a scoreless
bootstrap verifier enter the worker task. Hidden tests and evaluator stay outside
members. The local image contains the reference executable as root-owned execute
only, plus public reference documentation, Pi and compiler tools; image preflight
runs as a non-root user. Container main processes drop all capabilities, disallow
new privileges and have a 512 process limit. Original Harbor no-network policy
allows the scoped inference and Legion resource endpoints while blocking general
egress. Model-generated source must only be built/scored in isolated containers.

Run from the repository root with the prepared Python environment and task image:

```bash
# Set the source and interpreter variables in the parent fidelity README first.
mkdir -p experiments/fidelity/manage
flock -w 900 experiments/fidelity/manage/four.lock "$LEGION_PYTHON" -B \
  benchmarks/fidelity/reference/legion/live/launch.py rehearse \
  --seconds 150 --work experiments/fidelity/l-live-rehearsal-new \
  --image anyswarm-414-rehearsal-legion-source:local \
  --task experiments/fidelity/public-tasks/sharkdp--pastel.b60e899
"$LEGION_PYTHON" -B benchmarks/fidelity/reference/legion/live/verify.py \
  experiments/fidelity/l-live-rehearsal-new --rebuild
```

`preflight` takes the same arguments but launches no workers and makes no inference
request. `rehearse` drives the real four native clients through the original tools:
one member publishes, mentions a peer, the peer syncs and publishes a dependent
program, then the controller clock jumps to first-turn + 50 minutes. All four final
turns independently sync/build/execute the same main. This proves transport and
mechanism, not model collaboration or Pastel task quality. `verify.py --rebuild`
checks captured final tool results, mention cause and authorship, then independently
builds the sealed source in a fresh networkless container and changes one peer
input to establish its causal effect. It never executes generated source on host.

Real activation belongs to the experiment owner after separate authorization:

```bash
flock -w 900 experiments/fidelity/manage/four.lock "$LEGION_PYTHON" -B \
  benchmarks/fidelity/reference/legion/live/launch.py run \
  --seconds 3600 --work experiments/fidelity/l-live-authorized-new \
  --image anyswarm-414-rehearsal-legion-source:local \
  --task experiments/fidelity/public-tasks/sharkdp--pastel.b60e899 \
  --relay-url http://127.0.0.1:PORT/v1 \
  --relay-token-file /path/to/current-user-owned-0600-scoped-ticket
```

The scoped root ticket stays in the launcher bridge, not the workers. Workers get
only a random run bridge key. The bridge forwards only `/responses`, requires the
exact model and medium reasoning, admits at most four concurrent requests and
expires at the team deadline. No upstream credential is accepted as an argument.
The owner relay must enforce its own budget and revocation. SIGINT/SIGTERM closes
the model route first, stops original workers, removes only Docker resources with
this launch's unique ownership prefix and exports Git after all clients stop.
SIGKILL cannot run a process's cleanup; use SIGTERM and wait for `run.json`.

Every work directory must be fresh, ignored and named `experiments/fidelity/l-live-*`.
It contains private raw requests, sessions, tool results and controller state;
do not commit it. `run.json` records configuration, source/task/image identity,
completion/failure, native events, loop state, cleanup and sealed Git hashes.
`final-source.tar` and `final.bundle` are frozen after cessation. A settled final
can include upstream `skipped` states; actual completion and task quality require
reviewing recorded states and the independent external evaluator. The scoreless
bootstrap verifier is never a task score. No real inference is performed by the
preflight, controlled rehearsal or verifier.
