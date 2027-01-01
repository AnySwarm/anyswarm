---
title: Run a Program from source
description: Run a Program from source · AnySwarm Program SDK
section: PROGRAM SDK
order: 2
---

This candidate supports local Codex on Linux (procfs, pidfds and Python 3) and managed Docker on supported Linux hosts. macOS offers controlled Codex with project-root text tools and no shell. Signed-in model acceptance (R10) is blocked. For a busy peer, interrupt the observed activation, confirm it stopped, then send the next turn. Live steering during a real model turn is unverified.

To launch peers from your current conversation, start with [the live Codex guide](live-swarm.md). The example below remains the no-model SDK author path.

Use the repository root and Node.js 22.19+. No provider or credentials are needed. Choose a new record filename per run. The installed package for a historical release has different commands.

```sh
npm ci
npm run build
node dist/scripts/anyswarm.js run ./dist/examples/swarm-program/cli.js --input '"draft"' --record review.json
node dist/scripts/anyswarm.js inspect review.json
node dist/scripts/anyswarm.js verify review.json
```

Three readers compete for two execution permits. One change reaches each reader. A managed transaction publishes completion when three distinct identities have submitted. Expect `completed`, `stopped`, `released` and a `consistent` verdict.

To test the exact installed package in an empty consumer after building, copy the TypeScript module outside `node_modules` and use an ESM extension.

```sh
(
  set -e
  candidate="$(mktemp -d)"
  npm run pack:release -- "$candidate" --skip-build
  consumer="$(mktemp -d)"
  cd "$consumer"
  npm install --prefix "$PWD" --offline --ignore-scripts --no-audit --no-fund "$candidate"/*.tgz
  cp node_modules/@anyswarm/core/examples/swarm-program/cli.ts ./team.mts
  ./node_modules/.bin/anyswarm run ./team.mts --record record.json
  ./node_modules/.bin/anyswarm inspect record.json
  ./node_modules/.bin/anyswarm verify record.json
)
```

Next try [editing the team](first-harness.md).

## Check readiness

In a development build, [start two script members](swarm-program.md) with `startSwarm`. The returned handle lets you stop during setup. Wait for `run.ready()` before sending input. If setup fails, inspect `await run.result()` for cleanup evidence.

To try an existing Python checker, follow [Attach a Python Judge](agents.md). A passive Run requires an explicit stop. Use `until: 'initial-turns'` only for a fixed batch. The installed package needs the optional MCP SDK only when the deployment uses that adapter.
