# Persistent Board Service

Two Agents share a SQLite Board. A replacement Agent reads the committed findings. Runtime close exports the Board's public state for the Trace Viewer, including a count and an Entries table.

`business.ts` is an independent SQLite library with publish/list operations. `interface.ts` describes the public operations. `index.ts` binds authenticated callers and supplies lifecycle and observation hooks. `python/board.py` implements the same business operations in Python. `python/server.py` exposes ordinary GET/POST `/entries` REST routes using Python's standard library.

## Run from the installed SDK

Use Node 24 or later. The HTTP variant also needs Python 3. Run these commands in an empty directory. To use a source build, set `ANYSWARM_SDK_ARCHIVE` to the absolute path of its verified archive.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:-@anyswarm/core@0.5.0}"
npm install --save-dev typescript @types/node
cp -R node_modules/@anyswarm/core/examples/services/persistent-board demo
cd demo
npm run build
npm start
```

Before starting, configure OpenSandbox and the Pi Worker using the [Quickstart](../../../docs/en/quickstart.md). Set `ANYSWARM_MODEL_URL` and `ANYSWARM_MODEL_ID` for a Responses endpoint, plus `ANYSWARM_MODEL_TOKEN` if it requires authentication. The runner allows 16 model requests per Run, at most 1,024 output tokens per request and a 30-second request timeout.

The Host resolves one Worker image, registers Board, and grants the publisher only `publish` and the reader only `list`. Direct and code mode use `tools: []`. CLI mode explicitly enables Bash. Run a different mode with `BOARD_TOOL_MODE=code npm start` or `BOARD_TOOL_MODE=cli npm start`.

The runner asks the publisher to write one finding and asks the reader to retrieve it. It stops the publisher, starts a replacement reader, and checks the recorded Service results for the same entry, text and author across all three Agents. The runner prints the close status and report path before printing the verified finding. If cleanup is pending, keep the Run directory and inspect the report.

The local Board database lives in the Run directory under `service-data/board.sqlite`. Every successful publish commits immediately with SQLite WAL and `synchronous=FULL`. Stop and close preserve the database. Use `boardService({ storagePath })` to bind an explicit location. Recovery uses the original storage identity and blocks on missing or incompatible storage.

## Switch to ordinary Python HTTP

Set a Host credential and start the Python process in a terminal. The process prints its selected URL. The SQLite database persists across process restart.

```sh
export BOARD_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
python3 python/server.py --database "$PWD/board.sqlite" --port 8791
```

Use the same `BOARD_TOKEN` in the terminal running the TypeScript application.

```sh
BOARD_URL=http://127.0.0.1:8791 npm start
```

`httpBoardService` binds the same `boardInterface` to GET/POST `/entries`. The Host adds its authenticated Agent ID to the publish request. Model-supplied arguments contain only `text`. The credential stays on the Host, and the Python server accepts only requests authenticated with that credential. Runtime close releases the attached HTTP connection while the separately started Python process continues running. Stop that process in its terminal when finished. The local Board adapter provides state export and table hints. This ordinary HTTP example provides its business operations and leaves internal state export unprovided.

## Inspect Service state

```sh
npx anyswarm trace --root ./runs
```

Open the completed Run, expand **Service states**, and inspect the Board export. A publish call also links the Board state and original JSON. Export start/end times describe the framework's export work. The Board supplies its capture time and last committed entry ID as a business revision. These close/retirement observations have their own timestamps. The Viewer retains the individual publish call evidence alongside them.

## Watch a live Board

Copy this example from the installed SDK as shown above. Configure OpenSandbox and select an installed Worker with setup or `ANYSWARM_WORKER_IMAGE`. Open the example in a regular terminal and run:

```sh
anyswarm -u ./live.ts 'Watch the persistent Board'
```

Enter two short findings in the composer. Each commit appears in the stream with its row ID, and the status header updates the committed count. Use `/stop` to finish and `/trace` to inspect the saved Run. The example uses SQLite and does not spawn an Agent or call a model. SDK and RPC clients can read the live count, recent IDs and commit times through the Service observation hook. The final export remains available to Trace Viewer after the Harness closes.

## Author a different Service

Register the adapter and grant its operations explicitly.

```ts
const services = new ServiceRegistry();
services.register('board', boardService());
const base = { model: 'default', image, writable: false, tools: [] };
const profiles = {
  publisher: { ...base, services: { board: ['publish'] } },
  reader: { ...base, services: { board: ['list'] } },
};
```

Default registration and grants are independent. Runtime adds its protected `agent` Service automatically, and this Profile grants only Board operations. The Board runs inside the Host process and rejects independent CPU or memory configuration. Its metadata contains JSON Pointer paths and labels, which the Viewer renders as data. Public field selection and privacy belong to the adapter author.
