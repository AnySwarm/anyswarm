# Notes Harness

## Run from your project

```sh
cd my-project
anyswarm --harness notes --prompt "Inspect this project and explain how to verify it"
```

The writer and reader use the same captured project to publish and use a task observation. The reader exports an artifact that includes the retrieved note.

After installing the SDK, configure the model route, compatible Worker image and other runtime resources described below. A JavaScript config can also be supplied with `--config`. The common command saves its outputs outside the input directory by default.


The host imports only from `@anyswarm/core` for Runtime, Sandbox and Service author APIs. See the [Runtime guide](../../docs/en/runtime.md) for configuration and resource ownership.

Build the candidate from this checkout using [SDK preparation](../README.md#run-an-example-from-its-directory). Configure its backend using [Quickstart](../../docs/en/quickstart.md). Published packages retain their own bundled guides and source layout.

Two independent Agents hand off one supplied source fact through a custom Notes Service. The writer publishes the exact seeded text using `swarm notes put --input note-request.json --request-id notes-put`. The host seeds this request with a string `text` field containing `review-input.json`; passing that JSON text through `--text` would coerce it to an object and fail schema validation. The reader checks it and saves `review.md`, then copies that file to `followup.md` in a second turn. The host checks the Service author and read record and opens both files from the archive after stopping the reader.

The default `fact` is a fixture pinned to an earlier source revision. It is copied and compared as data; it is not a statement of the current architecture. Replace `fact` when you want the handoff to carry your own observation.

## Fixed handoff fixture

The `main.ts` entry below runs a seeded, fixed-turn verification fixture. The
project command above instead captures your directory and derives its observation
from your prompt. Both use the same custom Notes Service.

## Install and configure

This example requires Node.js 22.19 or newer, an authenticated OpenSandbox service reachable from the Controller, and a compatible worker image containing the selected executor. The repository Worker image ships Pi 1.3.0 and Codex CLI 0.172.0. Build and pack this checkout using
[SDK preparation](../README.md#run-an-example-from-its-directory). Set
`ANYSWARM_SDK_ARCHIVE` to the candidate archive's absolute path and run these
commands in an empty directory.

```sh
npm init -y
npm install --omit=dev --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
example=node_modules/@anyswarm/core/examples/notes
```

Set `ANYSWARM_NOTES_IMAGE` to your compatible worker image ID and `ANYSWARM_NOTES_MODEL_URL` to the trusted Responses endpoint, including the exact `/v1/responses` path. Set `ANYSWARM_NOTES_MODEL_TOKEN` if the endpoint requires a bearer token. Configure `ANYSWARM_NOTES_ADVERTISE_HOST` to the host's guest-reachable IPv4 address if it differs from `172.17.0.1`. The sample `config.ts` also reads optional lifecycle host, endpoint host and token variables. Model and lifecycle secrets stay on the host.

The sample uses Pi and the configured common model route by default (`openai` / `gpt-5.4` when model labels are omitted). Common `ANYSWARM_MODEL_*` and `ANYSWARM_EXECUTOR` variables take precedence over scoped Notes variables. To run Codex, set `ANYSWARM_NOTES_EXECUTOR=codex` and `ANYSWARM_NOTES_MODEL_ID` to the model served by your endpoint. `ANYSWARM_NOTES_MODEL_PROVIDER` labels the model and defaults to `openai` for Codex. For a custom configuration module, set `executor` and its `models` mapping. The same Reader thread handles both reader inputs. See the [backend guide](../../docs/architecture/16-pi-opensandbox-backend.md#codex-app-server) for the credential and trace contract.

```sh
node_modules/.bin/anyswarm run "$example/main.ts" --help
node_modules/.bin/anyswarm run "$example/main.ts" "$example/config.ts" > notes-result.json
```

`main.ts` imports Runtime, Service Registry, the configurable OpenSandbox backend, `runInput`, `runWithReport` and `readHarnessResult` from the public package exports. Turn order and business checks live in `main.ts`; the editable Service manifest and adapter live in `notes.ts`. Input/report/result helpers belong to the SDK rather than adjacent copied modules. The Harness uses `followUp` on an idle Agent after subscribing, with one input source and a fresh ID. An unknown or queued submission remains explicit and sends no replacement.

## Run and inspect the handoff

The example runs one fixed writer turn and two reader turns, then closes. The seeded `fact` is its project input. The host exclusively owns these inputs and their request IDs. To change a later reader turn, edit its input in `main.ts` before starting a new run. The example accepts no interactive directed input while the handoff is in progress. Ctrl+C or SIGTERM ends the current business wait and then enters the configured bounded cleanup. Check the returned per-Agent execution and cleanup receipts after either signal.

Read the final CLI report from `notes-result.json`. It contains the Runtime identity and saved report location, including when the command returned a business or cleanup failure. The shell commands below select that same identity and inspect its saved receipts.

```sh
runtime_id=$(node -e 'const fs=require("node:fs"); console.log(JSON.parse(fs.readFileSync("notes-result.json","utf8")).runtimeId)')
run_dir=$(node -e 'const fs=require("node:fs"),path=require("node:path"); console.log(path.dirname(JSON.parse(fs.readFileSync("notes-result.json","utf8")).reportPath))')
node_modules/.bin/anyswarm run "$example/main.ts" --result "$run_dir" --runtime-id "$runtime_id"
```

Result inspection reads `harness-report.json` and `runtime.json`, checks both recorded identities, and projects business failure, recorded Core status, per-Agent execution/cleanup, pending count and artifact availability. It reports the Harness result's location without printing its content or interpreting business acceptance. Open the indicated Harness report's `result.verifiedFiles` and reader archive to inspect the actual checked deliverables. A pending receipt remains pending even if another recorded receipt later reports complete. This command reads saved files and does not contact or control a running Runtime.

The running command exits 0 when its business function returned and cleanup and report save succeeded, and exits 1 when any of those failed. Result inspection exits 0 when both correctly identified reports were readable, including a recorded business failure, and exits 1 for missing, invalid, unreadable or foreign records. Invalid command arguments exit 2. Configuration import and startup failures emit a safe error code on stderr and exit 1. Run inspection with only its arguments; it does not load `config.ts` or require provider credentials.

With the default configuration, each fresh Runtime writes its own directory under `notes-runs`. Read `harness-report.json` for the business result, input receipts, Notes state, cleanup and any save failure. Core writes `runtime.json`, the ordered evidence file and, on successful collection, the reader's artifacts and manifest. A required collection failure can leave a sandbox and Slot pending. Inspect the reported Agent/provider identity and original error. Handle pending ownership in the same host process if embedding the example. The one-shot CLI has no cross-process recovery command.

## Change the collaboration

To use a different source observation, set `fact` in `config.ts` to an object with `baseline`, `source` and `finding`. Edit `createNotes` and its manifest to change the business Service and adjust Profile grants as needed. The example has no Mission, Task or Execution records. It demonstrates explicit Service handoff and continuity for one reader. Model quality and automated source review are outside its scope.

## Host assembly

[`project.ts`](project.ts) and [`main.ts`](main.ts) each own a Registry and explicitly register `notes`. [`notes.ts`](notes.ts) exports the Service definition and the records/read observations used for Host verification. The Host chooses CLI mode once at registration and separately grants the writer `put` and the reader `get`. [`config.ts`](config.ts) resolves one Worker image shared by both Profiles. The main loop verifies the published text, the reader files and the close receipt.
