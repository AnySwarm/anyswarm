---
title: Command line
description: Command line · AnySwarm Program SDK
section: PROGRAM SDK
order: 13
---

Load a trusted ESM module with a default Program and named `options` and `limits`. Use erasable TypeScript outside `node_modules` or compile to JS. Reserve stdout for the JSON summary. `--record` creates a new private file. Only durable deployments can recover, using the original version and directory. The Run reference is written to stderr in durable mode. A terminal recovery returns no new verification. Exit status 0 for `verify` requires a consistent record.

```text
anyswarm run <module> [--input <JSON>] [--request-id <id>] [--record <new-file>]
anyswarm recover <module> --run <id> [--request-id <id>]
anyswarm inspect <record.json>
anyswarm verify <record.json>
```

A report missing `execution`, `resources`, `artifacts` or `unresolved` cannot pass `verify`. An evidence gap yields `inconclusive` unless a contradiction can be proved. Both cases exit with status 1.

## Live team control (development candidate)

`anyswarm swarm <start|create|list|inspect|spawn|send|interrupt|stop|close>` controls a background interactive Run. `anyswarm swarm mcp` serves the same nine actions over stdio. Flags use kebab case; `--json '{"requestId":"..."}'` uses the shared camel-case schema. All ordinary stdout is JSON. See [the complete journey](../live-swarm.md) for receipts, safe retries, revisions, sandbox boundaries and cleanup.

Start/create require `goal` and finite `timeMs` (at most 24 hours). Defaults: four initial peers (`create`: zero), six maximum members, four simultaneous active turns, 30-minute turn limit, 4,096 activations, 128 queued work items, borrowed workspace and local signed-in Codex. A smaller explicit member ceiling also reduces omitted initial/concurrency defaults. `timeMs` includes preparation. Token caps are unsupported; unknown token/cost usage stays `null`.

`--auth-mode`, `--provider` and `--model` are selectable by both the CLI and MCP caller. The provider must be an existing name in the selected local Codex configuration, while the model may be an explicit supported model ID and is not treated as a provider-configuration whitelist. URLs, keys, account paths, binaries and deployment modules are never accepted from MCP arguments. `--codex-binary`, `--account-directory` and `--deployment` remain trusted CLI-only settings. `--auth-mode chatgpt` is the default. `--auth-mode gateway` is Linux-only, requires an existing provider name and matching native configuration, and keeps the same local sandbox, account-directory, writable-root and approval checks. Shell reads can extend beyond the project. Deployment modules export `profile({environment, project, observe, command, row, signal})` and must honor cancellation and the approved account/isolation boundary. Do not execute untrusted deployment modules. A Docker factory uses a #423 managed Workspace and `sessionProfile` with an explicit worker route; it cannot use `localCodexProfile` or local credentials. The owner validates expiry/cancellation again after an uncooperative preparation callback returns.

On macOS the binary, account directory and deployment overrides are rejected. See [controlled Codex](../live-swarm.md) for the read-only default, explicit write grant and separately authenticated CLI-only loopback Responses route.

| 0.7 interface / environment | Candidate behavior and upgrade |
| --- | --- |
| Plugin `swarm_start` / `swarm_create` / seven control tools | Same names; new protocol, launch receipts, project identity and revision rules. Reinstall plugin 0.2.0. No adoption of 0.7 private live state. |
| `anyswarm serve`, `host`, legacy worker/control aliases | Not restored as aliases. Use `anyswarm swarm mcp` and explicit nine actions. Settle old Runs with the old binary first. |
| `anyswarm inspect <record>` / `verify <record>` | Offline record analysis. They never reconnect to a live owner. Live inspection is `anyswarm swarm inspect`. |
| `run <module>` / `recover <module>` | Existing foreground Program contracts remain. Interactive dynamic Runs do not support transparent crash recovery. |
| Plugin activation/removal | `codex plugin remove anyswarm@anyswarm-local`; remove the local marketplace separately if desired. Install from the new archive and activate in a subsequent session. Already-open conversations use the CLI when their host permits it. |
| Local Codex login | ChatGPT by default. Linux also supports an explicit configured Gateway. Binary and account overrides are Linux CLI only. Gateway results do not establish signed-in acceptance. |
| Git worktrees | Each verified worktree root is a separate project. Subdirectories share discovery. Dirty/untracked data is visible in borrowed mode. |
| Managed storage | One seeded project per launch; members share it. Retained after all members leave. Result path and project ID appear in inspection. Clean up only after verifying no writers/resources remain. |
| Pi / DSH workers | Available through existing session Profiles and an explicit trusted deployment. Their lack of local Codex steering is reported as queued input. |
| Claude Code / Orca callers | May use the CLI or MCP when their host supports supervision. No new caller-specific integration is claimed. |
| OpenSandbox / remote workers | Existing configured environment contract. No local-account forwarding, cross-machine owner or automatic isolation downgrade. |
| Linux / macOS | This candidate supports local Codex on Linux (procfs, pidfds and Python 3) and managed Docker on supported Linux hosts. macOS offers controlled Codex with project-root text tools and no shell. Signed-in model acceptance (R10) is blocked. For a busy peer, interrupt the observed activation, confirm it stopped, then send the next turn. Live steering during a real model turn is unverified. |

Errors include `CONFLICT`, `AMBIGUOUS`, `DENIED`, `FULL`, `WRITERS_UNCERTAIN`, `MISSING_LOGIN`, `GATEWAY_PROVIDER_MISMATCH`, `UNSUPPORTED`, `BACKGROUND_UNAVAILABLE` and `OWNER_UNREACHABLE`. Unsupported protocol or endpoint identity fails before task data is sent. A killed owner provides read-only cached state; unresolved ownership must be inspected/reconciled separately before a new launch. A mutation with uncertain effects is not automatically replayed. Do not interpret `pending`, a native session-open frame, an activation settlement or a successful query as task verification.
