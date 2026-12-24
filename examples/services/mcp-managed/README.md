# Managed MCP and HTTP processes

This example registers an MCP stdio provider with `mcpService()` and an ordinary HTTP provider with `managedProcessLifecycle()`. The HTTP process commits its finding to a JSON file. The MCP process returns that same finding as structured output together with text and PNG content. Both providers use the package's root exports.

[host.ts](host.ts) owns the Registry, explicit Service names, Pi Worker selection and reader permissions. [service.ts](service.ts) exports the Service definitions. [run.ts](run.ts) schedules the Agent, checks actual recorded Service results, and returns the full Runtime close receipt through its JSON output.

## Install and build outside the checkout

Use Linux with Node 24 or later. Build and pack this checkout using
[SDK preparation](../../README.md#run-an-example-from-its-directory). Set
`ANYSWARM_SDK_ARCHIVE` to the candidate archive's absolute path and run these
commands in an empty directory.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
npm install --save-dev typescript @types/node
cp -R node_modules/@anyswarm/core/examples/services/mcp-managed demo
cd demo
npm run build
```

All process programs are TypeScript files compiled alongside the Host entry points. The copied package supplies its build and run scripts.

## Run with an Agent

Configure OpenSandbox and a Pi Worker using the [Quickstart](../../../docs/en/quickstart.md). Set `ANYSWARM_MODEL_URL` and `ANYSWARM_MODEL_ID` to an authorized Responses endpoint and model, and `ANYSWARM_MODEL_TOKEN` when authentication is required. `ANYSWARM_MODEL_PROVIDER` defaults to `openai`. Model requests have a 60-second timeout, and the Agent turn has a 180-second timeout.

```sh
npm start
```

The Host resolves the Worker image once. Its reader has `tools: []` and explicit permissions for `findings.describe` and `process.read`, exposed using Pi's default direct mode. Registering the MCP provider discovers its tool catalog. The reader's Profile grants access to `describe`. The Agent must call both Services and compare their returned messages.

After closing, the runner reads the actual `service-calls.jsonl` records and requires the fixed message `A committed process finding` from both calls, a structured MCP result, preserved text and image content, and `cleanup: complete`. A successful model response alone does not satisfy these checks. The output includes the full turn, close receipt and `reportPath`. Inspect the Run's Service calls and Runtime report at that path. Keep these private local files out of source control.

## Verify lifecycle and attached ownership

```sh
npm run lifecycle
```

This command runs real Linux subprocesses through the public Runtime API. It checks MCP readiness, stops and starts the managed HTTP process, confirms the replacement PID reads the original committed finding, retires the MCP provider, and closes the Runtime. It then confirms that the managed HTTP endpoint has stopped and the committed file remains.

The command also starts a separately owned HTTP process and registers an attached HTTP definition. After Runtime close, an actual HTTP read confirms that this upstream process is still running. The outer application stops its separately owned process in `finally`. An attached Service close releases its Host connection and admission. Ownership of the upstream process remains with the application that started it.

The lifecycle and recovery commands create no Agents and make no model requests. They supply the SDK's required dormant Profile and model configuration, then exercise Services and actual operating-system processes. The dormant Profile's image is never allocated. These commands can run before configuring a model or Worker.

## Reproduce Controller crash and recovery

```sh
npm run recovery
```

[recovery.ts](recovery.ts) starts [controller.ts](controller.ts) in a separate Node process. Once Runtime preparation has persisted both managed process identities, it sends `SIGKILL` to the Controller and confirms that both Service processes survived. A new Controller calls `recoverRuntime()` with the original Run directory, unchanged Service definitions, persistent storage and fixed callback configuration. The script checks the original Runtime and instance IDs, recorded MCP process identity, original storage path, retained finding, complete close receipt, and termination of both original processes. It runs this sequence once for ordinary recovery and once with `cleanupOnly: true`.

The HTTP process supports reconnecting to its original endpoint, so ordinary recovery reports it as ready. The original MCP stdio pipe is lost when its Controller dies. Runtime reports this MCP instance as blocked and retains its verified process identity for cleanup. Closing the recovered Runtime terminates that original process. Recovery uses the same Linux host and OS boot, original Run and storage, matching configuration and exclusive durable writer ownership.

The command prints one `verified: true` record per recovery mode, including the full close receipt and report path. If it fails, preserve its Run directory and inspect the pending cleanup evidence before retrying. Reuse the original definitions and environment for recovery.

## Host settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEMO_STORAGE_DIR` | `./runs` | Private persistent directory containing Run records and `finding.json` |
| `DEMO_PROCESS_PORT` | `8897` | Loopback HTTP process port |
| `DEMO_CALLBACK_PORT` | `8898` | Fixed Runtime callback listener port |
| `DEMO_ATTACHED_PORT` | `8899` | Separately owned process port in the lifecycle check |
| `ANYSWARM_RUNTIME_PUBLIC_URL` | Docker host address and callback port | Stable callback URL reachable by Workers |

Run one instance of these commands at a time, or choose a distinct storage directory and set all three ports. For a remote Sandbox deployment, set `ANYSWARM_RUNTIME_PUBLIC_URL` to the stable Host callback URL that its Workers can reach. Keep the callback URL, ports, process arguments, environment, storage and installed example location stable across crash recovery. The Linux process helper verifies PID, process start time and OS boot identity before stopping an owned process. Its backend rejects resource settings it cannot enforce. The example uses fixed executable paths and argument arrays.
