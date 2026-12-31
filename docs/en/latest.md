---
title: Releases and migration
description: Releases and migration · AnySwarm Program SDK
section: PROGRAM SDK
order: 14
---

## Install the 0.8.0 candidate

Use Node.js 22.19+ and a reviewed archive. Set the absolute path below and compare its SHA-256 with the supplied digest before installing. The example runs without credentials or a model. For a checkout see [source setup](quickstart.md).

```sh
archive='/absolute/path/to/anyswarm-core-0.8.0.tgz'
consumer="$(mktemp -d)" &&
cd "$consumer" &&
npm install --prefix "$PWD" --offline --ignore-scripts --no-audit --no-fund "$archive" &&
cli="$PWD/node_modules/.bin/anyswarm" &&
"$cli" --version &&
cp node_modules/@anyswarm/core/examples/swarm-program/cli.ts program.mts &&
"$cli" run ./program.mts --input '"draft"' --record review.json &&
"$cli" inspect review.json &&
"$cli" verify review.json
```

Expect version `0.8.0`, three activations, `completed`, `stopped`, `released` and `consistent`. Use a fresh record path on each run. Copy TypeScript outside node_modules so Node can strip types. Once the exact release is public, the registry equivalent is `npm install --save-exact @anyswarm/core@0.8.0`.

## Migrate from npm 0.7.0

Some main revisions including [fc6580f4](https://github.com/AnySwarm/anyswarm/tree/fc6580f41da8517f370d5e8545fead540667c440) already use the Program API while reporting 0.7.0. Identify the source commit, archive digest and CLI path before switching. Keep the original binary, reader and private records. Finish old Runs and reconcile outstanding cleanup with their original deployment. Leave unresolved state intact. Install separately, use a new private root and rebuild permissions and limits. Verify shutdown and cleanup before moving work. To roll back, drain new Runs first and reopen only the old state with the old binary.

| npm 0.7.0 or deployment | 0.8.0 compatibility |
| --- | --- |
| Runtime, Harness, Services, RPC, trace server | Removed. Port to a Program, Host and Medium. Use `run` with an ESM Program. `recover` supports eligible fixed Programs only. |
| Top-level `start`, `send`, `close`, old aliases | Use `anyswarm swarm <action>` with new flags, request IDs and launch receipts. For live status use `swarm inspect --run LAUNCH`. Plain `inspect` and `verify` read offline Program records. |
| Codex plugin | The nine MCP names remain. The protocol changed. For removal and optional reinstall of plugin 0.2.0 see [CLI compatibility](reference/cli.md). The CLI works independently. |
| Git and storage | Subdirectories share discovery. Sibling worktrees are separate. Borrowed projects expose dirty and untracked files. Managed projects persist after close. Preserve pending leases until writer exit is proven. |
| Linux | Local Codex requires procfs, pidfds, Python 3 with ChatGPT sign-in by default. Shell access defaults to workspace-write and includes broader reads unless explicitly scoped. Managed Docker requires a supported same-host Linux deployment with separate worker configuration. |
| Linux Gateway | Use `--auth-mode gateway --provider NAME`. The name must match local configuration and both native thread provider fields before a turn. Model selection is separate. Authentication never falls back. |
| Optional Linux scope | The Host sets `ANYSWARM_CODEX_PROJECT` to the canonical borrowed root. Keep a separate private `CODEX_HOME` (0700, no saved project trust), the pinned native Linux x64 Codex 0.180.0 binary and a dedicated `http://127.0.0.1:PORT/v1` Responses provider. Keep this setting across clients. See [client digest and restrictions](live-swarm.md#optional-linux-project-boundary). |
| macOS | Signed OpenAI standalone Codex only. Default read-only. Explicit workspace-write adds writes. Eligible root files support read, write and whole-content equality up to 64 KiB of raw UTF-8. No shell or test runner. The optional CLI loopback route requires separate authentication. |
| Other clients | Pi and DSH require configured session Profiles. Claude Code and Orca can call the CLI or MCP if supervision permits. OpenSandbox requires its own environment. No legacy integrations are inherited. |

See [live controls](live-swarm.md) and [migration decisions](../architecture/31-program-cutover.md). A signed-in task result and busy-turn steering remain unverified. Interrupt the observed activation, confirm it stopped and send a new turn. Live input tokens, output tokens and cost are `null` even for managed workspaces. Direct Codex traffic bypasses SDK Gateway accounting. Pi requires an explicit deployment and has no built-in live `--backend pi`. Loopback and previous builds do not establish real inference on this candidate.
