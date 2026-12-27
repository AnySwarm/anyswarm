# Prompts and model-visible instructions

## Swarm Program process inputs

The [process adapter](../../src/process/index.ts) receives the current activation and its scoped port. A trusted command reads one JSON line containing `self`, `activation`, `cause` and the current binding projection. Its tool requests and the replies use the same line protocol. The application owns any additional model instructions inside that command.

For `codexExecutor` the host selects the configured Medium and topic from current grants for managed, receipted appends. Only a nonempty string on `start` or `input` reaches the CLI. The complete prompt is that string, unchanged, sent by `child.stdin.end(input)`. No roster, grant, proof, wrapper or repository system text is added. Invalid input or a missing grant ends the turn before the command starts. The CLI can construct its own additional context. AnySwarm cannot recover that context from the activation.

The command is `codex exec --skip-git-repo-check --ephemeral --sandbox read-only --color never --output-schema <schema> -`. The [complete schema](../../src/process/intent.schema.json) requires a single string property `value` and forbids additional properties. Only after successful exit and writer clearance does the host parse the output and attempt a scoped append under `result-<activation ID>`. The model cannot select an operation or destination. The [opt-in probe](../../test/m2a/codex-probe.ts) supplies exactly `Do not use any tools. Return exactly {"value":"SWARM_OK"}.` as its input. Neither this probe text nor the loopback server's fixed reply is a production default.

## Swarm Program Gateway requests

The trusted script supplies the entire input object to `model.request(alias, body, request)` during an activation. There is no fixed instruction prefix or repository prompt template. The [transport](../../src/gateway/transport.ts) snapshots the JSON, rejects caller-supplied `model`, `stream` and `background`, injects the chosen route's model and `stream: false`, and serializes the canonical object. Queueing happens after this snapshot. No transcript, Agent identity, tool list or other activation context is implicitly inserted into the body.

At grant time the transport sends one HTTP POST to the configured HTTPS endpoint, with loopback HTTP permitted for local endpoints. Headers select JSON, the host-generated operation ID as `Idempotency-Key` and optional bearer authentication. Redirects fail and no request is retried by the transport. Each direction defaults to a 256 KiB limit. An accepted reply requires HTTP 200 and one UTF-8 JSON object without an error. When present, status must equal `completed`. The caller receives a copy of the response. The [live probe](../../test/m3/live.ts) uses operator-supplied `ANYSWARM_M3_INPUT` and `ANYSWARM_M3_MAX_OUTPUT`, then independently checks completion, nonempty assistant text and metered usage. See [accounting](30-swarm-program.md#m3-shared-model-admission).

## Resumable Codex turns

The [session executor](../../src/codex/index.ts) starts a trusted [worker](../../src/codex/worker.ts) under the process supervisor. Before launching a model the worker requires a local receipted append grant for the configured destination. For a change it reads one item and first looks up the output by subscription and change ID. A committed output skips the model and proceeds to acknowledgement. Any unresolved receipt fails the turn. For an explicit activation the input is its value. Strings pass unchanged. Objects, numbers, booleans and null use `JSON.stringify`. There is no extra text prefix, prompt for compaction, or automatic sharing of other members' histories.

The [app-server client](../../src/codex/turn.ts) sends optional deployment instructions verbatim in `developerInstructions` on `thread/start` or `thread/resume` and the text in the sole `turn/start` input. The [two-reviewer example](../../examples/swarm-program/codex.ts) sends objects with `revision` and `draft` in the input and assigns these instructions respectively.

- `Find subtle correctness errors. Compare revisions within this thread.`
- `Review runtime and memory cost. Compare revisions within this thread.`

The external client retains its own history and configuration. A stopped activation is not proof of provider cancellation. Only a completed turn with a final nonempty answer can be submitted. An append or ack failure is never converted to model feedback. Until the output commits, another attempt may incur another charge. See the [source manifest](prompts/source-manifest.json) and [migration details](31-program-cutover.md).
