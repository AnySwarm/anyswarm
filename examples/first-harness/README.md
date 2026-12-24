# First SDK Harness: a verified Service handoff

Two Agents exchange a fresh release reference through a host-owned Handoff
Service. The publisher reads the reference in its isolated Sandbox. The writer
retrieves it using its own Service permission and writes `delivery.txt`. The host
checks the authenticated author and reader, then checks the exact bytes in the
writer's Sandbox and again after export.

This is a small SDK exercise for Profiles, Services and artifact verification.
The foreground channel defaults to `preview`, so the ordinary run has no midway
questions. Explicit SDK and RPC question clients are available below.

## Prepare and run the exported source

Use Node.js 22.19 or later and the candidate archive built from this checkout
with [SDK preparation](../README.md#run-an-example-from-its-directory).
Use that candidate CLI to prepare OpenSandbox and a compatible Worker with
`anyswarm setup`. Published versions retain their own bundled documentation. The example inherits setup's
executor, image and connection. Local setup needs Docker and the selected Pi or
Codex installation; an existing OpenSandbox needs its authenticated connection
and a callback address reachable by its Workers. No additional business service
is needed: Handoff runs in the host process.

Configure an existing streaming model endpoint with tool support. Set
`ANYSWARM_MODEL_URL`, and set `ANYSWARM_MODEL_ID` and `ANYSWARM_MODEL_PROVIDER` for
your model. Pi defaults to `gpt-5-mini`; Codex requires an explicit model ID. The
provider defaults to `openai`. Set `ANYSWARM_MODEL_TOKEN`
in the host environment only if the endpoint requires authentication. Pi supports
`ANYSWARM_MODEL_PROTOCOL=responses` or `chat-completions`; Codex requires
`responses`. The endpoint URL must match that protocol.

```sh
anyswarm eject first-harness --dir ./first-harness
cd ./first-harness
npm install
npm run start -- --cwd ./input --prompt "Prepare a release handoff." --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

The export contains the Harness, Service, configuration, question client and input
directory, together with the exact SDK archive used by `npm install`. It does not
require a checkout of AnySwarm or any sibling example. When running from the
AnySwarm repository instead, build the repository and run
`node dist/scripts/anyswarm.js run examples/first-harness/harness.ts --cwd
examples/first-harness/input --prompt "Prepare a release handoff." --output-dir
./runs`.

## Change the channel or configuration

```sh
ANYSWARM_FIRST_CHANNEL=beta-east npm run start -- --cwd ./input \
  --prompt "Prepare a release handoff." --output-dir ./runs
```

A channel starts with a lowercase letter and contains at most 24 lowercase
letters, digits or hyphens. For further changes, edit `config.ts`, or create a
complete configuration such as:

```ts
import defaults from './config.js';

export default { ...defaults, channel: 'staging' };
```

Pass it as `npm run start -- --config ./custom.ts --cwd ./input --prompt "Prepare
a release handoff."`. A supplied configuration is used directly; it is not
silently overwritten with environment values. The default configuration reads
common `ANYSWARM_*` connection settings before saved setup values, and
`ANYSWARM_EXECUTOR` before setup's executor. Set `ANYSWARM_WORKER_IMAGE` to an image
compatible with an executor override when necessary. With neither selection,
the executor falls back to Pi. `ANYSWARM_CONTEXT_WINDOW` can supply a context limit
of at least 2048 tokens for an unlisted model; edit `models.default.capabilities`
for its other capabilities.

The default shared gateway limit is 32 model requests. Each Agent turn has a
120-second deadline; Runtime close has a 60-second wait. These are bounds, not a
promise about model response time or cost. The example uses two Agent slots in
one Runtime.

## Inspect the result

The foreground command prints a final result record. Successful delivery has
`outcome: "completed"`, `acceptance.status: "verified"`, `export.status:
"complete"` and `cleanup.status: "complete"`. `acceptance.file` identifies the
exported file; `acceptance.bytes` and `acceptance.sha256` describe the bytes that
were checked. Its content is:

```text
reference=<fresh 12-character hexadecimal reference>
channel=preview
```

Both lines end with a newline. The reference is generated per Run, supplied only
to the publisher, and read by the writer through Handoff. The input directory is
captured as a snapshot; neither Agent writes back to it. `result.handoff` records
the real author, reader and request IDs. `reportPath` points to the saved host
report, while `cleanup.receipt` retains the original Runtime close receipt.

Check export and cleanup separately from business outcome. A pending required
export remains `export.status: "pending"` with the raw resource identity in
`cleanup.pending`; a completed turn does not make it verified. An exported file
with wrong bytes fails acceptance without being relabelled a cleanup failure.
A failed or cancelled run retains the available business and cleanup evidence.
No file is published to a real release channel by this exercise.

## Explicit SDK and RPC questions

The advanced terminal client opts into question events. These commands ask for
the channel even if the foreground preset is set:

```sh
npm exec -- anyswarm run ./session.ts ./input "Prepare a release handoff."
npm exec -- anyswarm run ./session.ts --rpc ./input "Prepare a release handoff."
```

`session.ts` uses `createHarnessSession` directly or wraps the JSONL CLI with
`HarnessRpcClient`. It answers the pending `questionId` using `respond`, observes
completion, and stops on terminal EOF or interruption. A custom JSONL client can
use `anyswarm --harness ./harness.ts --mode rpc --interaction questions`, submit a
`run` operation, then answer the emitted question. An SDK client explicitly sets
`clientCapabilities: { questions: true }`. Plain foreground and clients without
question support use the preset channel.

## Read and modify

| File | Responsibility |
| --- | --- |
| `harness.ts` | Profiles, publisher/writer turns, questions, exact byte checks and result projection. |
| `handoff.ts` | Service schemas, authenticated publish/take and caller evidence. |
| `config.ts` | Setup inheritance, model protocol, budgets and foreground channel. |
| `session.ts` | Explicit SDK/RPC question client. |
| `AGENTS.md` | Short instructions for the coding agent editing your exported source. |

Controlled tests exercise the real Runtime and authenticated Service Bridge with
a simulated Worker transport, including wrong bytes and pending export. Installed
Worker/model tests live in `test/first-harness-installed.test.ts` in the AnySwarm
repository and require a configured backend. Passing controlled tests alone does
not establish that a particular external model or Worker is ready.
