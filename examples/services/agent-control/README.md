# Built-in Agent Service

[The Host entry](main.ts) resolves the Pi Worker image once and calls [the runner](run.ts). The runner passes an empty Registry to Core, which adds the built-in `agent` Service. The lead Profile explicitly grants `spawn`, `get`, `send` and `stop` and allows it to spawn the child Profile. The child has no Service permissions. The lead selects CLI mode and Bash.

[The script](flow.sh) reads the real child ID from the spawn receipt, gets that child, sends a follow-up input and stops the child. The send receipt confirms that the input was accepted. A caller that needs to wait for the child's work should observe its settled event before stopping it.

## Run from the installed SDK

Build and pack this checkout using
[SDK preparation](../../README.md#run-an-example-from-its-directory). Set
`ANYSWARM_SDK_ARCHIVE` to the candidate archive's absolute path and run these
commands in an empty directory. The build puts `flow.sh` beside the compiled runner so the lead can receive it as an initial file.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
npm install --save-dev typescript @types/node
cp -R node_modules/@anyswarm/core/examples/services/agent-control demo
cd demo
npm run build
npm start
```

Before starting, configure OpenSandbox and the Pi Worker using the [Quickstart](../../../docs/en/quickstart.md). Set `ANYSWARM_MODEL_URL` and `ANYSWARM_MODEL_ID` for a Responses endpoint, plus `ANYSWARM_MODEL_TOKEN` if it requires authentication.

The result includes `turn` on a successful round, the original Runtime `close` receipt, and `reportPath` when available. If spawning or input execution fails after Runtime creation, `failure` records the stage, error code and a public message. The runner still closes the Runtime and returns that same result shape. The CLI prints the result and exits with status 1 for a business failure or pending cleanup. Verify the four Service results in `service-calls.jsonl` or the Trace Viewer with `npm exec -- anyswarm trace --root ./runs`. For a completed Run, the receipt reports `close.cleanup: "complete"`. Keep the Run directory and inspect the linked report and pending resources.
