# Messages: a custom Service handoff

This small SDK tutorial shows two Agents communicating through a Service. The
writer publishes a project observation; the reader retrieves it, checks the
project and writes the transmitted text to an artifact. The host checks the
exported file independently.

The `messages` CLI alias loads this example. Its purpose is to demonstrate Service
registration, separate Profile permissions, host observation and file handoff.
For complete collaboration systems, see [the use-case index](../../use-cases/README.md).

## Run against a project

Build the checkout once and prepare the common infrastructure described in
[Quickstart](../../docs/en/quickstart.md). From this example directory:

```sh
node ../../dist/scripts/anyswarm.js --harness messages \
  --cwd /absolute/path/to/project \
  --prompt 'Inspect this project and explain how to verify it'
```

The installed CLI also exposes this entry:

```sh
cd my-project
anyswarm --harness messages --prompt 'Inspect this project and explain how to verify it'
```

Set `ANYSWARM_MODEL_URL`, optional `ANYSWARM_MODEL_TOKEN`, `ANYSWARM_MODEL_PROVIDER` and
`ANYSWARM_MODEL_ID`, plus the Sandbox/Worker connection when using non-default
infrastructure. Pi defaults to `openai/gpt-5.4`. Select Codex with
`ANYSWARM_EXECUTOR=codex` and its model configuration. `--config` can provide a trusted
JavaScript configuration module. The common host stores output outside the input
directory and returns its report path; `--output-dir` chooses another location.

## Install and build matching sources

Build a candidate archive from this checkout using
[SDK preparation](../README.md#run-an-example-from-its-directory). Set
`ANYSWARM_SDK_ARCHIVE` to its absolute path and run these commands in an empty
directory. Use the bundled documentation for an already published version. Copy the
example sources from the SDK you installed.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
npm install --save-dev typescript @types/node
cp -R node_modules/@anyswarm/core/examples/messages demo
cd demo
npm run build
npm start
```

Configure the Sandbox, Worker and model environment before the final command.
The result reports business, artifact verification and `coreClose` separately.
Read `coreClose.receipt` and `reportPath` when cleanup is pending. The diagnostic
exits successfully after the exact received bytes are verified and cleanup is
complete.

## Define a Service and grant operations

[`messages.ts`](messages.ts) exports `createMessageService`. Its `service`
definition adapts the retained HTTP JSON manifest inside this module. The default
business implementation stores messages in the Host process. The Host owns the
Registry and grants each role its operations explicitly, as in
[`handoff.ts`](handoff.ts).

```ts
import { resolveSandboxConnection, ServiceRegistry, workerImageFor } from '@anyswarm/core';
import { createMessageService } from './messages.js';

const image = resolveSandboxConnection().image ?? workerImageFor('pi');
const services = new ServiceRegistry();
services.register('messages', createMessageService().service, { toolMode: 'cli' });
const base = { image, model: 'default', writable: true };
const profiles = {
  writer: { ...base, services: { messages: ['put'] } },
  reader: { ...base, services: { messages: ['get'] } },
};
```

Pass `services` and `profiles` to `createRuntime`. This example chooses CLI mode
and requires Bash in each Agent's effective local tools. In the Agent, the generic
CLI returns a `ServiceReply` whose business value is in `.result`.

```sh
printf '%s' '{"key":"review","text":"Ready to check"}' \
  | swarm service invoke messages put --stdin --request-id publish-review
printf '%s' '{"key":"review"}' \
  | swarm service invoke messages get --stdin --request-id read-review \
  | jq -er '.result.text'
```

The diagnostic runner retains the `swarm messages` shorthand, which returns the
business value directly. Its reader uses `.text`. The Bridge authenticates each
Agent and enforces its grants. The message state belongs to the Service.

## Connect an existing HTTP Service

Register the HTTP definition from the factory's `service` field.

```ts
services.register('messages', createMessageService({ url, token }).service, { toolMode: 'cli' });
```

Alternatively, set `ANYSWARM_SDK_MESSAGE_URL` and `ANYSWARM_SDK_MESSAGE_TOKEN` for this runner. The remote
application must already implement HTTP JSON v2. The adapter sends
`POST /v2/put` and `POST /v2/get` relative to the configured URL with
`{ input, envelope, caller }`, and expects `{ ok: true, result }` on success.

The bearer token belongs to the host. The operation identity travels in
`envelope.operation_id` and the `Idempotency-Key` header. If a write reply is
lost, reconcile using that original identity instead of creating another write.
The external Service remains running after the Harness closes.

## Verify the handoff

[`project.ts`](project.ts) consumes the user's directory and prompt.
[`handoff.ts`](handoff.ts) is a separate fixed-payload diagnostic, invoked from
the built checkout root with `node dist/scripts/anyswarm.js run ./examples/messages/handoff.ts`. It seeds a
value in the writer's files, then compares the reader's exported `received.txt`
byte for byte. Its report goes under `handoff-runs/` unless `ANYSWARM_SDK_OUTPUT`
overrides it. The common project runner has its own input and report handling.

The host subscribes to Runtime events before sending work. Service call evidence,
Agent execution, independent artifact verification and cleanup are recorded
separately. A failed task, unverified required artifact, pending cleanup or failed
report save produces a nonzero result.

For a second authoring example, see the
[GitHub issues adapter](../services/github-issues/README.md), which wraps a scoped
host CLI. See [Services](../../docs/en/services.md) for the public contract.
