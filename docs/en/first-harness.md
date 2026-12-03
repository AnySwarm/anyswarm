---
title: Build your first SDK Harness
description: Run a two-Agent Service handoff without questions, verify the exported bytes, then opt into SDK or RPC question handling.
section: TUTORIALS
order: 9
---

A publisher reads a unique reference, passes it through a host Service, and a writer retrieves it to create `delivery.txt`. The host checks the authenticated publisher and the exact bytes before and after export. The default run uses the release channel `preview` and asks no questions.

## 1. Pick the matching source package

**This revised tutorial uses the current source candidate.** Stable `0.5.2` contains the earlier example and does not provide the new `first-harness` eject target or its consumer author guide. Build and install the candidate from the [source instructions in Quickstart](quickstart.md#build-and-install-from-source-main), checking out the revision that contains these tutorial files before packaging. For an unmerged candidate, use its reviewed branch or commit rather than assuming `main` already includes it. Retain the source commit and archive hash. Do not combine these sources with an older installed SDK.

The [example README](../../examples/first-harness/README.md), [author AGENTS.md](../../examples/first-harness/AGENTS.md), [Harness](../../examples/first-harness/harness.ts), [configuration](../../examples/first-harness/config.ts), [Handoff Service](../../examples/first-harness/handoff.ts), [question client](../../examples/first-harness/session.ts), [TypeScript configuration](../../examples/first-harness/tsconfig.json) and [input README](../../examples/first-harness/input/README.md) are available from this site's matching source build. Eject creates the project manifest and includes the exact SDK archive; downloading an individual source file does not install its dependencies.

## 2. Install and connect

After installing the matching candidate CLI, export the complete project into a new directory:

```bash
anyswarm eject first-harness --dir ./first-harness
cd ./first-harness
npm install
```

Prepare Docker/OpenSandbox and a supported executor as described in [Quickstart](quickstart.md#2-prepare-opensandbox-and-the-worker). Use the project's own CLI so the SDK and Worker build materials agree:

```bash
npm exec -- anyswarm setup
```

The example reads the saved connection, selected executor and Worker image. Explicit `--config` supplies your own configuration; otherwise it uses `config.ts`. `ANYSWARM_EXECUTOR` can override the saved executor. Configure your actual model endpoint:

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'
```

Use a model supported by your selected executor. Pi also supports a streaming Chat Completions endpoint with `ANYSWARM_MODEL_PROTOCOL=chat-completions`; Codex requires Responses. The controlled setup smoke verifies the Runtime integration, not these provider credentials.

## 3. Run the handoff without questions

```bash
npm start -- --cwd ./input --prompt 'Prepare a release handoff.' --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

`input/` is included in the export and keeps capture separate from the project's dependencies and Run outputs. The preset channel is `preview`; set `ANYSWARM_FIRST_CHANNEL=beta-east` to choose another noninteractive channel.

The Harness creates one Runtime with publisher and writer Profiles and the Handoff Service. It reserves each Agent's input while `runInput` waits for that turn. The Service records the authenticated publisher; the writer has permission to fetch the reference. The host checks the reference and channel in `delivery.txt`, then requests a required export and checks those exported bytes again. No client question capability is enabled in this default path.

Inspect `outcome`, `acceptance`, `export` and `cleanup` separately. A complete successful result includes `acceptance.status: "verified"`, `export.status: "complete"` and `cleanup.status: "complete"`. The acceptance receipt identifies the actual file and SHA-256. This verifies the handoff and exact bytes, not an open-ended research conclusion. Pending export or cleanup remains pending even if the content check passed.

## 4. Opt into SDK or RPC questions

The same Harness supports explicit question clients. `session.ts` enables that capability, listens for a question, and sends the terminal answer using its `questionId`. Use these modes when learning the protocol:

```bash
# In-process SDK client
npm exec -- anyswarm run ./session.ts ./input 'Prepare a release handoff.'

# JSONL RPC client
npm exec -- anyswarm run ./session.ts --rpc ./input 'Prepare a release handoff.'
```

These clients ask for the channel, such as `beta-east`, and the exported bytes must reflect that answer. Foreground `harness.ts` does not become interactive by adding a questions flag; JSONL question transport is explicit RPC. See the [RPC and CLI reference](reference/cli.md) and the advanced [harness-session source example](../../examples/harness-session/README.md).

The source package for this tutorial runs the four original TypeScript files through either client without a compile step. On stable 0.5.2, use the in-process SDK client for the copied source files or compile the example before running RPC.

Running in a terminal displays the final business result once. For the no-question SDK Run, the default Trace root is the standard Harness state directory. Use the printed replay command or the report directory if the Run selected a different path. The current source Viewer can discover saved reports even if Runtime startup failed.

## 5. Extend the workflow

Read the exported author guide before changing the Profiles, permissions or acceptance. Keep shared state in the Service, validate caller identity, and keep host checks independent of the Agent's own success claim. Bound turns and close time, and keep export and cleanup evidence intact on failure.

Continue with [Parallel Swarm](build-your-harness.md): three researchers inspect a real repository, review one another's findings, and hand their shared board to a synthesizer.
