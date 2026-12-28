# Original Agensh Pandoc live variant

This launcher runs the pinned, unmodified Agensh application and native Codex
clients against the real Gitea, Mattermost, Board, router and secret services.
It is the **Codex 0.180.0 / gpt-6.1-sol / medium variant**, not the official
Copilot/high condition. Four seats share one 3,600-second work window. Kickoff
DMs target offsets 0, 30, 60 and 90 seconds; actual readiness delays are recorded.
No model route is available during preparation.

From the repository root, with its private Python environment and source pin:

```sh
# Set the source and interpreter variables in the parent fidelity README first.
mkdir -p experiments/fidelity/manage
"$AGENSH_PYTHON" -B benchmarks/fidelity/reference/agensh/live/launch.py prepare \
  --work experiments/fidelity/a-live-unique --source "$AGENSH_REF"
flock -w 900 experiments/fidelity/manage/four.lock \
  "$AGENSH_PYTHON" -B benchmarks/fidelity/reference/agensh/live/launch.py rehearse \
  --work experiments/fidelity/a-live-unique --seconds 180
```

`prepare --build` builds original Dockerfiles with Codex pinned to 0.180.0.
Without that flag all named images must already exist. The task image is pinned
by digest. Preparation records every tracked source file's SHA-256, image IDs,
seed hashes and exported prompt hashes. Startup rejects changed source or images.
Every run needs a fresh directory; preparation and rehearsal perform no paid calls.
The rehearsal endpoint supplies controlled tool responses and checks transport;
it is not a model-quality observation.

A separately authorized formal launch replaces `rehearse` with `run` and adds:

```sh
--relay-url http://127.0.0.1:PORT/v1 \
--relay-token-file experiments/fidelity/private-ticket \
--start-marker experiments/fidelity/a-live-start.json
```

The token file must have mode 0600. The relay accepts only loopback HTTP upstream
URLs; workers receive an expiring local scope key, never the upstream ticket.
The route permits only Responses calls for the fixed model/effort and at most four
concurrent requests. It closes at the shared deadline. The `run` window is fixed
to 3,600 seconds. This command does not authorize the caller to launch inference.

Deployment changes are limited to private isolated Compose names/networks,
removing published host ports and the edge frontend, resource bounds, random
service credentials, and the scoped model relay. Original skill/runtime, router,
worker entrypoint, prompts and tool implementations remain unchanged. DockerHost
state is placed under the ignored run directory before its initialization.
The image's root-owned reference executable is execute-only for workers.

At the deadline, the launcher freezes the Gitea main commit and exports that
exact commit with the upstream submission exporter; unmerged branches and later
commits are excluded. Routers stop first, workers archive while services remain
live, then the stack, its networks and the local relay stop. `cleanup.json`
records the checked absence of owned containers and networks. `summary.json`,
`wakes.json`, `frozen-head.json`, private service logs and `export/` remain under
the ignored directory. These contain raw private evidence and must not be committed.
