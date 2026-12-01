---
title: Build a Swarm Harness
description: Build a real parallel multi-agent Research Swarm — 3 researchers explore concurrently over a shared board, cite each other's findings, and hand off to a synthesizer.
section: TUTORIALS
order: 10
---

This guide uses the same installed SDK and public Harness interface as the [first Harness](first-harness.md). Three Agents review a project in parallel, read and cite one another’s findings, then hand the board to a synthesizer that exports a verified `report.md`.

## Install the example

Follow [first Harness setup](first-harness.md#2-install-and-connect) in an empty directory to install the published SDK or a verified candidate archive, prepare the Worker and configure a streaming Responses endpoint. Copy the sources and compiler configuration from that installed SDK.

```bash
sdk=node_modules/@anyswarm/core
[ -d "$sdk" ] || sdk=node_modules/@anyswarm/anyswarm
example="$sdk"/examples
cp "$example"/parallel-swarm/{board.ts,board-service.ts,harness.ts} .
cp "$example"/first-harness/tsconfig.json .
```

Use a separate directory for this Harness if you already copied First Harness sources elsewhere. Keep the installed SDK, its copied examples and compiler configuration together. To edit current repository sources, install their matching [source archive](../../examples/README.md#run-an-example-from-its-directory) before copying them.

## Share findings through a Service

`FindingsBoard` stores each finding, its author and citations. `boardService` exposes `publish` and `search` with schemas, uses the authenticated caller as the author, and provides a state export. Researcher Profiles may post and read. The synthesizer is read-only on the board and can write in its own workspace.

## Run two parallel rounds

The Harness imports the SDK’s `runInput` for both rounds. It sends one input per idle Agent, with a unique request ID and a bounded wait, and waits for the group before starting the next round. The first round uses the user’s prompt. The second asks Agents to read their peers’ output and cite it in a new finding. The Harness checks the board after each round and stops the researchers before starting the synthesizer.

The scheduler must reserve each Agent’s input for the duration of its turn. Independent Agents can run concurrently. If admission or execution becomes unknown, inspect Runtime state and reconcile or close the affected Runtime before submitting another turn to that Agent. Aborting the wait does not abort the Worker. See [Runtime](runtime.md) for the separate interruption and cleanup controls.

## Run it and inspect the report

```bash
./node_modules/.bin/tsc
mkdir -p input
printf 'export const cache = new Map<string, string>();\n' > input/cache.ts
./node_modules/.bin/anyswarm --harness ./dist/harness.js --cwd ./input \
  --prompt 'Review cache.ts for resource risks and publish concrete findings.' --output-dir ./runs
./node_modules/.bin/anyswarm trace --root ./runs
```

The Harness requires new findings after review and independently checks the exported `report.md`. Read the file and checksum from the final `artifacts` list, and check `cleanup.status` separately. The same default Harness export can be passed to `createHarnessSession` or loaded through RPC.
