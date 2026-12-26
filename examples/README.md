# SDK examples

Start with the [Swarm Program](swarm-program/index.ts) and [patterns](swarm-program/patterns.ts) for the new autonomous SDK. The examples below use the existing sandbox Runtime.

Each step teaches a single interface or collaboration concept in the current SDK. Read the steps in order or start at the interface you want to change. For a complete application, see [Use cases](../use-cases/README.md).

| Step | What you change | What you can check |
| --- | --- | --- |
| 1 · [Author a Harness](authoring/README.md) | Change the local configuration and result logic | Inspect the result without creating a Runtime |
| 2 · [Control a Session](agent-session.ts) | Set the Profile, send input and inspect the Agent Session | Compare the input receipt, Session state and stop receipt |
| 3 · [Authorize a handoff](first-harness/README.md) | Give the publisher and reader different Service operations | Compare published bytes with the collected delivery |
| 4 · [Change delivery](messages/README.md) | Run the message adapter locally or attach an HTTP endpoint | Check the received file and who owns shutdown |
| 5 · [Share a record](notes/README.md) | Change the note published by the writer | Follow the reader's lookup and next input |
| 6 · [Coordinate parallel work](parallel-swarm/README.md) | Configure the shared Board and two rounds of review | Trace citations to source files and inspect the collected report |
| 7 · [Drive an interactive Run](harness-session/README.md) | Send input and answer a question through an SDK or RPC client | Compare admission, progress and completion |

[Service integrations](services/README.md) cover operation grants, managed processes, persistent state, MCP and external tools. Their prerequisites vary. The [current Runtime guide](../docs/en/runtime.md) lists the supported controls.

## Run an example from its directory

Use a package built from the same source as the example. From this checkout, install dependencies and build a local archive.

```sh
npm ci
npm run pack:release -- /absolute/path/to/empty-output
```

In a new directory outside the checkout, set `ANYSWARM_SDK_ARCHIVE` to the absolute path of the resulting tarball. The following example creates an editable project without starting any Agent.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?set the archive path}"
./node_modules/.bin/anyswarm eject example --dir ./my-harness
```

Follow the [authoring instructions](authoring/README.md) to run the project. For an Agent-backed example, first configure the [Sandbox and model](../docs/en/quickstart.md). A successful export checks source packaging only. Inspect the example's business result and cleanup receipt after a run.

Use the guides included with your installed SDK. The [previous layout](https://github.com/AnySwarm/anyswarm/tree/c79f36d101bbe09d4264bd3ab4ccb129f7731945/examples) is available at the last revision before the split.
