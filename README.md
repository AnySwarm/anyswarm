# AnySwarm

Build a team of agents that can react to shared state after setup returns. A Run has one Host responsible for authorization, wakeups, execution capacity, operation receipts and cleanup. A controller is optional.

**0.8.0 candidate · breaking upgrade.** npm 0.7.0 uses the old Runtime. Earlier main builds also reported 0.7.0 after switching to Programs. Check the commit and archive SHA-256. Finish existing Runs with their original deployment. Use separate state and follow the [migration guide](docs/en/latest.md).

## Try the installed CLI without a model

Use Node.js 22.19+ and the absolute path to a verified archive. For a source build see [SETUP](SETUP.md).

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

[中文](docs/zh/overview.md) · [Author guide](docs/en/swarm-program.md) · [Examples](examples/README.md) · [Architecture](docs/architecture/INDEX.md) · [Contributing](CONTRIBUTING.md)

The installed [AutoResearch migration](examples/swarm-program/autoresearch-migration/README.md) also includes an offline verifier for four recorded calls and the final append. This deterministic example runs without model inference or an official checker.

## Start work from your existing Codex conversation

This candidate supports local Codex on Linux (procfs, pidfds and Python 3) and managed Docker on supported Linux hosts. macOS requires signed standalone OpenAI Codex. It supports reading and comparing eligible root text files and explicitly authorized writes up to 64 KiB UTF-8, without shell access. Signed-in model acceptance (R10) is blocked. For a busy peer, interrupt the observed activation, confirm it stopped, then send the next turn. Live steering during a real model turn is unverified.

Linux defaults to ChatGPT authentication and workspace-write. Ordinary local mode permits shell commands and broader reads. Gateway authentication requires a configured provider. The optional Linux project boundary additionally requires a Host-selected borrowed root, dedicated account, pinned Linux x64 client and loopback Responses service. See [configuration](docs/en/live-swarm.md#optional-linux-project-boundary). macOS defaults to read-only.

After the local install above, change into a trusted Linux Git worktree in the same shell. Replace LAUNCH with the receipt ID. The following commands require authorized model access. Your conversation remains available while peers work on the shared project.

```sh
"$cli" swarm start --request-id sdk-regressions \
  --goal 'Reproduce the SDK failures, add tests and repair them. Preserve my edits. Do not commit.' \
  --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4 --continue
"$cli" swarm list
"$cli" swarm inspect --run LAUNCH
"$cli" swarm close --run LAUNCH --request-id close-team
```

A receipt identifies preparation; inspection later shows the actual Run, revisions, active/waiting counts and cleanup. Reconnect from a new client in the same Git worktree. Goal withdrawal fences writers before replacement. Workspaces survive the last member. Live token counts and cost remain null, including for managed projects. Pi requires a session Profile and an explicit deployment. There is no built-in live Pi backend.

**This is not the published 0.7 CLI.** Read the [live Codex journey and installation](docs/en/live-swarm.md) / [中文](docs/zh/live-swarm.md) for candidate installation, plugin activation, sign-in, permission boundaries and Linux supervision. Scripted tests do not establish real-model or macOS acceptance; the [remaining release gates](https://github.com/AnySwarm/anyswarm/issues/426) stay open. Use the [SDK author path](docs/en/swarm-program.md) for custom collaboration policies.

## Run the three-reader example from source

Use Node.js 22.19 or newer. The SDK has no runtime npm dependencies. The supervised process and optional Codex adapters additionally require Linux with procfs, pidfds and Python 3.

```sh
npm ci
npm run build
node dist/scripts/anyswarm.js run ./dist/examples/swarm-program/cli.js --input '"draft"' --record review.json
node dist/scripts/anyswarm.js inspect review.json
node dist/scripts/anyswarm.js verify review.json
```

Choose a new destination for each record. This deterministic Program needs no model credentials. Three members independently consume one change, with only two execution permits. A custom Medium accepts one submission per identity and publishes a completion event only after all three have contributed. Expect three activations, a completed Run, stopped execution, released resources and a consistent record. The record describes observable behavior and omits the draft and private business results.

## Build and deploy

Run `npm run examples:expressiveness` after building to exercise the [single member and seven collaboration examples](docs/en/expressiveness.md) without credentials. They cover a passive Board, continuous work, Git locks, overlapping declarations and handoff, anonymous search, dynamic delegation and a dependency-aware task team.

The [CLI module](examples/swarm-program/cli.ts) exports the Program as default plus `options` and `limits`. A library caller can keep deployment and policy in separate files.

```ts
import { createHost } from '@anyswarm/core/run'
import { openRecord } from '@anyswarm/core/analysis'
import program, { options, limits } from './team.js'

const host = createHost(options)
const handle = await host.start(program, 'draft', limits, { requestId: 'trial-1' })
const report = await handle.result()
const verification = openRecord(await handle.exportRecord()).verify()
```

| Import below `@anyswarm/core` | Use |
| --- | --- |
| `/build` | Define the Program, its setup and optional online policy |
| `/run` | Start, observe, supply authorized input, interrupt, retire, stop, reconcile and recover |
| `/analysis` | Decode a record and check recorded invariants offline |
| `/adapters` | Implement a Medium, Provider, Executor or ArtifactSink, or run trusted scripts |
| `/process` | Supervise Linux commands, manage private directories and publish selected files |
| `/codex` | Resume a read-only Codex thread per member, including change-driven activations |
| `/sessions` | Project authorized tools to Codex, Pi, DSH or FreeHand with a local worktree, Docker or OpenSandbox |
| `/http` | Attach a remote JSON endpoint with explicit uncertainty |
| `/gateway` | Share a bounded in-process model pool across participating Runs |

The Host cannot confine arbitrary JavaScript or shell commands. A directory lease provides ownership tracking. Use an independently isolated deployment for untrusted work. Direct model traffic, including Codex, does not participate in Gateway budgets. Same-host recovery supports a restricted fixed topology. [Read the boundaries](docs/architecture/30-swarm-program.md#eligibility-and-ownership) before choosing a deployment.

## Verify the implementation

```sh
npm test
npm run eval:routing
npm run eval:infra -- --readers 4 --changes 32 --permits 2
```

The [evaluation specification](docs/designs/swarm-program/M4.md) explains matched controls, deliberate failures and what can be inferred. The [migration and measurement notes](docs/architecture/31-program-cutover.md) distinguish indexed routing from end-to-end execution.

MIT · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)
