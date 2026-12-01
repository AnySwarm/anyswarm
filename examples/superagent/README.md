# Local SuperAgent

This example keeps a personal Agent running on Linux. Send it local events to
work on Markdown files or set a reminder. A Pi Router assigns work to a
conversation or responds directly. Two Worker Sessions can run at once. The
daemon publishes file snapshots and replies under a private state directory.

## Prepare

Use Node.js 24 and Linux with `flock`. Follow the
[Quickstart](https://github.com/AnySwarm/anyswarm/blob/v0.4.0/docs/en/quickstart.md) for the AnySwarm CLI, OpenSandbox and
the built-in Pi Worker. The example was tested with the v0.4.0 archive and
a locally built Worker. Copy this example to a directory outside the checkout
and there install the exact SDK archive alongside these scripts:

```sh
npm install --no-save "$ANYSWARM_ARCHIVE"
```

Set `ANYSWARM_MODEL_URL` to the complete upstream endpoint and
`ANYSWARM_MODEL_ID` to the configured model ID. Set
`ANYSWARM_MODEL_PROVIDER` for a named custom Responses route such as
`kimi_proxy` and supply the credential via `ANYSWARM_MODEL_TOKEN` when
required. The host uses its normal AnySwarm connection settings. The
credential stays in the host model gateway. This example reads environment
configuration. You can supply the same endpoint, credential and model as your
local Pi configuration.

## Run

Start the daemon in a dedicated terminal or as a Linux user service. Use a
private state directory with a short path for the Unix socket. Pass only the
Markdown file paths you want to expose to the Workers:

```sh
node cli.mjs serve ./assistant-state ./project quickstart.md testing.md
```

For recovery of the daemon's Sandbox resources after a process crash on the
same Linux boot, set `SUPERAGENT_CALLBACK_PORT` before the first launch. The
configured AnySwarm advertise host must be a reachable non-loopback IPv4
address. Reserve three consecutive ports starting with the configured base.
Restart with the same state directory, model, endpoint and port settings. A
user service can use the command above as its ExecStart with the model
settings in an owner-only environment file. Give the service manager enough time to wait for active SDK turns,
recovery and Sandbox cleanup. The stop command waits for a cleanup receipt.

From another terminal, submit an event and look up the receipt:

```sh
cat > event.json <<'JSON'
{"id":"docs-1","session":"docs","path":"quickstart.md","text":"Read the quickstart and add a short troubleshooting section."}
JSON
node cli.mjs submit ./assistant-state event.json
node cli.mjs status ./assistant-state docs-1
```

Use a new event ID for each new request. Repeat an event unchanged to retrieve
its existing status. To follow up, provide the same session and file path.
You can also omit both fields and describe the existing conversation in the
message. The Router can select an eligible existing session. It can reply
with a question if the request needs clarification. Unbound file requests
start with an explicit session and allowed path.

Submit a reminder in the same way with a `due` Unix timestamp in
milliseconds. Its state is `scheduled` until the time arrives.
The submitting terminal can exit as soon as the daemon returns a receipt.
See `replies/<event-id>.json` for delivered replies and `artifacts/` for
verified snapshots. Work is staged in the Sandbox. Review the artifact before
applying it to your own project.

```sh
node cli.mjs status ./assistant-state
node cli.mjs stop ./assistant-state
node cli.mjs status ./assistant-state
```

A status response includes the event, Router decision, result or reason,
reply receipt, session and instance identifiers. The overall status shows up
to 128 recent events; lookup by ID also works after shutdown. Shutdown reports
Sandbox cleanup separately from event delivery.

After a forced process exit, pending work, reminders and replies remain on
disk. An execution with an uncertain outcome becomes `unknown`. Use its
stored identities to review what happened. After that review,
`node cli.mjs acknowledge ./assistant-state EVENT_ID` unblocks that
conversation without replaying the original input. If durable cleanup was
enabled, the daemon first tries to finish cleanup using the recorded Runtime
identities. Read any pending cleanup receipt before resuming. With cleanup
complete, a later request may open a new Pi Session from the last verified
artifact. A live retained Worker keeps its existing Pi Session and files.

See [the acceptance checklist](ACCEPTANCE.md) for the verified paths.
