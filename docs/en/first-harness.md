---
title: Build your first SDK Harness
description: Install a fixed AnySwarm archive and run a two-Agent handoff with a terminal reply, byte verification, and cleanup.
section: TUTORIALS
order: 9
---

A publisher reads a reference from its workspace and asks you where to send it. You choose the channel in the terminal. A second Agent retrieves the reference through a Service and writes a checked delivery file. Start with the [Linux prerequisites in Quickstart](quickstart.md#prerequisites). Use Node.js 22.19+ with npm and a model endpoint that supports streaming and tool calls.

## 1. Pick your SDK version

Use the published `@anyswarm/anyswarm@0.4.1` SDK or a candidate built from current source. For a candidate, verify the archive checksum and set `ANYSWARM_SDK_ARCHIVE` to its absolute path. See [the source Quickstart](quickstart.md#build-and-install-from-source-main) to build it yourself. Take the example sources from the installed package. A candidate and the published SDK can have the same version number while exposing different APIs. For v0.4.0, follow its [versioned tutorial](https://github.com/AnySwarm/anyswarm/blob/v0.4.0/docs/en/first-harness.md).

## 2. Install and connect

In a fresh directory, install the SDK as a normal dependency and run its own CLI. This works without a global AnySwarm installation. Install a supported Pi on the host first as shown in [Quickstart](quickstart.md#2-prepare-opensandbox-and-the-worker).

```bash
npm init -y
npm pkg set type=module
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:-@anyswarm/anyswarm@0.4.1}"
npm install --save-dev typescript @types/node
./node_modules/.bin/anyswarm setup --backend pi
```

Wait for `"infrastructure": "ready"` and `"ok": true`. The controlled smoke checks Worker startup, Service calls, Gateway traffic, files, export and deletion. The example uses `resolveSandboxConnection()` to read the connection in the same environment. Its own imported SDK prepares the local image from that package’s build materials if needed.

## 3. Configure the model

Provide a streaming Responses endpoint that supports tool calls. For Pi with a streaming Chat Completions endpoint, also set `ANYSWARM_MODEL_PROTOCOL=chat-completions` and change the URL to match. Omit the token when your endpoint does not require one.

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' ANYSWARM_MODEL_TOKEN && export ANYSWARM_MODEL_TOKEN && printf '\n'
```

### Add the standard Harness and run it

Copy the source files and compiler configuration from the SDK you installed.

```bash
example=node_modules/@anyswarm/anyswarm/examples/first-harness
cp "$example"/{harness.ts,session.ts,handoff.ts,config.ts,tsconfig.json} .
```

The module's default export is a `Harness` with `apiVersion: 1`, `id: 'first-harness'` and `run(context)`. The [current repository version](../../examples/first-harness/harness.ts) uses the new Service registration API and pairs with the archive built from that source.

The Harness owns two Profiles and the Handoff Service. The publisher reads the unique reference from its Sandbox and publishes it with a question. `runInput` waits for the exclusive publisher turn. The Harness checks the Service's authenticated publisher, then calls `context.askUser` with that Agent and the Run signal. The writer fetches the same reference with its own permission and uses your answer in `delivery.txt`. The Harness checks the bytes in the Sandbox, requests required export and checks the exported bytes again. The Session manages question identities, answer admission, observation and the final Run report.

`session.ts` handles terminal input and passes the reply to `respond`. Compile the files and run the same definition in process, over RPC, or in one-shot foreground mode.

```bash
./node_modules/.bin/tsc
mkdir -p input
node dist/session.js ./input 'Prepare a release handoff.'
PATH="$PWD/node_modules/.bin:$PATH" node dist/session.js --rpc ./input 'Prepare a release handoff.'
ANYSWARM_FIRST_CHANNEL=beta-east ./node_modules/.bin/anyswarm --harness ./dist/harness.js --cwd ./input --prompt 'Prepare a release handoff.'
```

Use a separate input directory so capture excludes the example's dependencies and Run output. Both clients prompt for a channel such as `beta-east`. The one-shot foreground takes its channel from `ANYSWARM_FIRST_CHANNEL` and prints a final JSON record. JSONL clients may run explicit foreground with `--interaction questions` and answer by `questionId`. A successful run has `outcome: "completed"`, `acceptance.status: "verified"`, `export.status: "complete"` and `cleanup.status: "complete"`. Read the file named by the acceptance receipt, check its `channel=` line and compare its SHA‑256. Use the same Run's `reportPath` for the complete Host report.

## 4. Diagnose and extend

- Inside an Agent, `swarm service invoke handoff publish --help` shows the authorized schema. With the candidate CLI it also lists required fields and shows example calls when a valid example can be derived. Try a number for the reference and then correct it to the 12-character reference. `SERVICE_INPUT_INVALID` and `request_outcome: not_executed` mean the adapter did not run. For an unknown outcome, query or retry with the same request ID and payload. Use a new request ID when you correct the payload. See [Services](services.md).
- Keep writes in the writable Agent workspace. For temporary files there, make a temporary subdirectory and remove it before collection. An image can restrict `/tmp`. For a large input pass a short summary and selected files or ranges. Set `ANYSWARM_CONTEXT_WINDOW` when you know the upstream's actual per-request limit. The Runtime trace can show provider-reported input and output tokens. Treat missing usage as unknown.
- Use `anyswarm trace --root ./runs` and select the runtime ID. The failure summary gives the role, phase, error code, and available Agent and request IDs. Search `evidence.jsonl` and `service-calls.jsonl` in that run directory for those IDs. A closed or settled Agent does not attest business success. If cleanup is pending or unknown, inspect the close report before discarding the run directory.
- Call the SDK’s `runInput` only on idle Agents whose input your application reserves. Distinct Agents can run in parallel. The helper subscribes before sending, requires accepted admission and a successful settlement, and disposes its waiter on completion, error, abort or timeout. If admission or execution was uncertain, inspect `runtime.get` and close the Runtime or explicitly reconcile the request before reusing that Agent. A cancelled wait does not cancel Worker execution. See [Runtime](runtime.md) for `interrupt` and `close`.

Continue with the [source-based parallel Swarm tutorial](build-your-harness.md) to add parallel research rounds and synthesis.
