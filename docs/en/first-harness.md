---
title: Build your first SDK Harness
description: Install the AnySwarm SDK from npm and run a two-Agent handoff with a terminal reply, byte verification, and cleanup.
section: TUTORIALS
order: 9
---

A publisher reads a reference from its workspace and asks you where to send it. You choose the channel in the terminal. A second Agent retrieves the reference through a Service and writes a checked delivery file. Start with the [Linux prerequisites in Quickstart](quickstart.md#prerequisites). Use Node.js 22.19+ with npm and a model endpoint that supports streaming and tool calls.

## 1. Pick your SDK version

This tutorial uses `anyswarm run` from [AnySwarm v0.5.2](latest.md#v052). Copy the examples from the same SDK package you install below.

## 2. Install and connect

In a fresh directory, install the SDK as a normal dependency and run its own CLI. This works without a global AnySwarm installation.

```bash
npm init -y
npm install @anyswarm/core@0.5.2
```

To prepare a new local OpenSandbox, first [install a supported Pi](quickstart.md#2-prepare-opensandbox-and-the-worker), then run `./node_modules/.bin/anyswarm setup --mode local --backend pi`. With an existing deployment, [configure its endpoint, authentication, callback and Worker image](sandbox.md), then run `./node_modules/.bin/anyswarm setup --mode existing` and `./node_modules/.bin/anyswarm doctor --mode existing --smoke`.

Wait for `"infrastructure": "ready"` and `"ok": true`. The controlled smoke checks Worker startup, Service calls, Gateway traffic, files, export and deletion. The example uses `resolveSandboxConnection()` to read the connection in the same environment. Its own imported SDK prepares the local image from that package’s build materials if needed.

## 3. Configure the model

Provide a streaming Responses endpoint that supports tool calls. For Pi with a streaming Chat Completions endpoint, also set `ANYSWARM_MODEL_PROTOCOL=chat-completions` and change the URL to match. Omit the token when your endpoint does not require one.

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' ANYSWARM_MODEL_TOKEN && export ANYSWARM_MODEL_TOKEN && printf '\n'
```

### Add the standard Harness and run it

Copy the TypeScript sources from the SDK you installed. The installed CLI runs them directly.

```bash
sdk=node_modules/@anyswarm/core
example="$sdk"/examples/first-harness
cp "$example"/{harness.ts,session.ts,handoff.ts,config.ts} .
```

The module's default export is a `Harness` with `apiVersion: 1`, `id: 'first-harness'` and `run(context)`. The [current repository version](../../examples/first-harness/harness.ts) uses the new Service registration API and pairs with the archive built from that source.

The Harness owns two Profiles and the Handoff Service. The publisher reads the unique reference from its Sandbox and publishes it with a question. `runInput` waits for the exclusive publisher turn. The Harness checks the Service's authenticated publisher, then calls `context.askUser` with that Agent and the Run signal. The writer fetches the same reference with its own permission and uses your answer in `delivery.txt`. The Harness checks the bytes in the Sandbox, requests required export and checks the exported bytes again. The Session manages question identities, answer admission, observation and the final Run report.

`session.ts` uses the SDK in process, handles terminal input and passes the reply to `respond`. This is the direct TypeScript route for the pinned 0.5.2 package. The optional foreground command supplies its channel in advance.

```bash
mkdir -p input
./node_modules/.bin/anyswarm run ./session.ts ./input 'Prepare a release handoff.'
```

For an optional one-shot foreground Run with the channel supplied in advance:

```bash
ANYSWARM_FIRST_CHANNEL=beta-east ./node_modules/.bin/anyswarm run ./harness.ts --cwd ./input --prompt 'Prepare a release handoff.'
```

Use a separate input directory so capture excludes the example's dependencies and Run output. The SDK session prompts for a channel such as `beta-east` and prints its final JSON report. The one-shot foreground takes its channel from `ANYSWARM_FIRST_CHANNEL`; it prints progress on a terminal and a final JSON record when stdout is redirected. A successful run has `outcome: "completed"`, `acceptance.status: "verified"`, `export.status: "complete"` and `cleanup.status: "complete"`. Read the file named by the acceptance receipt, check its `channel=` line and compare its SHA‑256. Use the same Run's `reportPath` for the complete Host report.

**RPC version boundary:** published npm 0.5.2 cannot run the copied raw TypeScript example through `session.ts --rpc` because its child Harness path expects the missing compiled JavaScript file. Use the SDK session above. RPC with compiled example files is supported; question-capable JSONL clients use `--mode rpc --interaction questions` and answer by `questionId`. Foreground mode does not accept `--interaction questions`. The unreleased source candidate for [#360](https://github.com/AnySwarm/anyswarm/issues/360) fixes the raw TypeScript RPC path and adds the business result to the foreground terminal summary.

## 4. Diagnose and extend

This example does not set `outputRoot`, so it uses `${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs`, not a project-local `./runs`. After a Runtime has saved its records, open the installed Viewer with:

```bash
./node_modules/.bin/anyswarm trace --root "${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs"
```

Set `outputRoot` on the SDK Session or `--output-dir` on the foreground Harness command to choose a different root. A private temporary-directory fallback can also change the location. Use the actual printed replay command, or pass the directory containing `reportPath` as `--root`. In npm 0.5.2, an admitted Run that fails before Runtime creation can still save `project-run.json`, which the Viewer does not discover; read that file directly. See [Trace Viewer](trace-viewer.md) for the unreleased #360 report-only view and automatic list updates.

- Inside an Agent, `swarm service invoke handoff publish --help` shows the authorized schema. The CLI also lists required fields and shows example calls when a valid example can be derived. Try a number for the reference and then correct it to the 12-character reference. `SERVICE_INPUT_INVALID` and `request_outcome: not_executed` mean the adapter did not run. For an unknown outcome, query or retry with the same request ID and payload. Use a new request ID when you correct the payload. See [Services](services.md).
- Keep writes in the writable Agent workspace. For temporary files there, make a temporary subdirectory and remove it before collection. An image can restrict `/tmp`. For a large input pass a short summary and selected files or ranges. Set `ANYSWARM_CONTEXT_WINDOW` when you know the upstream's actual per-request limit. The Runtime trace can show provider-reported input and output tokens. Treat missing usage as unknown.
- Select the recorded Runtime ID in Trace Viewer. The failure summary gives the role, phase, error code, and available Agent and request IDs. Search `evidence.jsonl` and `service-calls.jsonl` in that Runtime directory for those IDs. A closed or settled Agent does not attest business success. If cleanup is pending or unknown, inspect the close report before discarding the Run directory.
- Call the SDK’s `runInput` only on idle Agents whose input your application reserves. Distinct Agents can run in parallel. The helper subscribes before sending, requires accepted admission and a successful settlement, and disposes its waiter on completion, error, abort or timeout. If admission or execution was uncertain, inspect `runtime.get` and close the Runtime or explicitly reconcile the request before reusing that Agent. A cancelled wait does not cancel Worker execution. See [Runtime](runtime.md) for `interrupt` and `close`.

Continue with the [source-based parallel Swarm tutorial](build-your-harness.md) to add parallel research rounds and synthesis.
