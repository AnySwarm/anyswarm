# Persistent Board Service

Create an empty application directory outside the checkout and install the candidate archive produced by `npm pack`. Node 24 and Python 3 are required for the full example.

```sh
npm init -y
npm pkg set type=module
npm install /absolute/path/to/anyswarm-anyswarm-0.4.1.tgz
cp -R node_modules/@anyswarm/anyswarm/examples/services/persistent-board/. .
npm install --save-dev typescript @types/node
npm pkg set scripts.build="tsc -p tsconfig.json" scripts.start="node dist/run.js"
npm run build
```

Configure the supported Sandbox connection and an authorized Responses model endpoint using `ANYSWARM_MODEL_URL`, `ANYSWARM_MODEL_ID`, and, when needed, `ANYSWARM_MODEL_TOKEN`. The sandbox connection follows the standard SDK environment resolution. The example selects Pi and bounds the model gateway to 16 requests with 1,024 output tokens each.

Two Agents share a SQLite Board. A replacement Agent reads the committed findings. Runtime close exports the Board's public state for the Trace Viewer, including a count and an Entries table.

`business.ts` is an independent SQLite library with publish/list operations. `interface.ts` describes the public operations. `index.ts` binds authenticated callers and supplies lifecycle and observation hooks. `python/board.py` implements the same business operations in Python. `python/server.py` exposes ordinary GET/POST `/entries` REST routes using Python's standard library.

## Run from an installed candidate

Use Node 24 or later and Python 3. Copy this entire example directory outside the repository. Set `CANDIDATE` to the absolute path of the SDK archive produced by `npm pack`, then run the following commands in the copied directory.

```sh
npm install "$CANDIDATE"
npm run build
```

Configure the Sandbox/Worker using the [Quickstart](../../../docs/en/quickstart.md). Supply `ANYSWARM_MODEL_URL` and `ANYSWARM_MODEL_ID` for an authorized Responses endpoint, plus `ANYSWARM_MODEL_TOKEN` when authentication is required. The runner allows at most 16 model requests and 1,024 output tokens per request. Running it starts Agents and uses the configured model allowance.

```sh
BOARD_TOOL_MODE=direct npm start
```

Use `BOARD_TOOL_MODE=code` for Pi code mode. Both configurations set `tools: []`. The CLI configuration selects `['bash']` explicitly.

```sh
BOARD_TOOL_MODE=cli npm start
```

The runner creates two Agents, asks the first to publish a fixed finding, asks the second to read it, stops the first, then creates a replacement and asks it to read the same finding. It prints each observed model result and the final cleanup receipt. Inspect the actual Board entries and Service call records to verify behavior. Each default local Board database lives in its Runtime Run directory under `service-data/board.sqlite`. Every successful publish commits immediately with SQLite WAL and `synchronous=FULL`. Closing or stopping the Service preserves the database. `boardService({storagePath})` explicitly selects an existing shared storage location. Recovery uses the original storage identity and blocks on missing or incompatible storage.

## Switch to ordinary Python HTTP

Set a Host credential and start the Python process in a terminal. The process prints its selected URL. The SQLite database persists across process restart.

```sh
export BOARD_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
python3 python/server.py --database "$PWD/board.sqlite" --port 8791
```

Use the same `BOARD_TOKEN` in the terminal running the TypeScript application.

```sh
BOARD_URL=http://127.0.0.1:8791 BOARD_TOOL_MODE=direct npm start
```

`httpBoardService` binds the same `boardInterface` to GET/POST `/entries`. The Host adds its authenticated Agent ID to the publish request. Model-supplied arguments contain only `text`. The credential stays on the Host, and the Python server accepts only requests authenticated with that credential. Runtime close releases the attached HTTP connection while the separately started Python process continues running. Stop that process in its terminal when finished. The local Board adapter provides state export and table hints. This ordinary HTTP example provides its business operations and leaves internal state export unprovided.

## Inspect Service state

```sh
npx anyswarm trace --root ./runs
```

Open the completed Run, expand **Service states**, and inspect the Board export. A publish call also links the Board state and original JSON. Export start/end times describe the framework's export work. The Board supplies its capture time and last committed entry ID as a business revision. These close/retirement observations have their own timestamps. The Viewer retains the individual publish call evidence alongside them.

## Author a different Service

Register the adapter and grant its operations explicitly.

```ts
const services = new ServiceRegistry();
services.register('board', boardService(), { toolMode: 'direct' });
const member = {
  model: 'default',
  image: 'YOUR_PI_WORKER_IMAGE',
  writable: false,
  tools: [],
  services: { board: ['publish', 'list'] },
};
```

Default registration and grants are independent. Runtime adds its protected `agent` Service automatically, and this Profile grants only Board operations. The Board runs inside the Host process and rejects independent CPU or memory configuration. Its metadata contains JSON Pointer paths and labels, which the Viewer renders as data. Public field selection and privacy belong to the adapter author.
