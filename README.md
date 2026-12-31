# AnySwarm

Build a team of agents that can react to shared state after setup returns. A Run has one Host responsible for authorization, wakeups, execution capacity, operation receipts and cleanup. A controller is optional.

**Breaking change on main.** Older releases use a different SDK and CLI. Use a source build for the commands below. Finish or clean up existing Runs with their original deployment before upgrading. Read the [migration guide](docs/architecture/31-program-cutover.md) before removing an old installation.

[中文](docs/zh/overview.md) · [Author guide](docs/en/swarm-program.md) · [Examples](examples/README.md) · [Architecture](docs/architecture/INDEX.md) · [Contributing](CONTRIBUTING.md)

## Start work from your existing Codex conversation

This candidate supports local Codex on Linux (procfs, pidfds and Python 3) and managed Docker on supported Linux hosts. macOS offers controlled Codex with project-root text tools and no shell. Signed-in model acceptance (R10) is blocked. For a busy peer, interrupt the observed activation, confirm it stopped, then send the next turn. Live steering during a real model turn is unverified.

The development candidate restores a bounded background team on your current checkout. Ask Codex to use the AnySwarm Skill, or use the CLI in the same conversation after installing the reviewed candidate. Your conversation remains available while peers work on the shared project.

```sh
anyswarm swarm start --request-id sdk-regressions \
  --goal 'Reproduce the SDK failures, add tests and repair them. Preserve my edits. Do not commit.' \
  --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4 --continue
anyswarm swarm list
anyswarm swarm inspect --run LAUNCH
anyswarm swarm close --run LAUNCH --request-id close-team
```

A receipt identifies preparation; inspection later shows the actual Run, revisions, active/waiting counts and cleanup. Reconnect from a new client in the same Git worktree. Goal withdrawal fences writers before replacement. Workspaces survive the last member. Native token usage remains unknown when unavailable.

**This is not the published 0.7 CLI.** Read the [live Codex journey and installation](docs/en/live-swarm.md) / [中文](docs/zh/live-swarm.md) for candidate installation, plugin activation, sign-in, permission boundaries and Linux supervision. Scripted tests do not establish real-model or macOS acceptance; the [remaining release gates](https://github.com/AnySwarm/anyswarm/issues/426) stay open. Use the [SDK author path](docs/en/swarm-program.md) for custom collaboration policies.

## Run the three-reader example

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

MIT · [Security](SECURITY.md) · [Unreleased changes](CHANGELOG.md)
