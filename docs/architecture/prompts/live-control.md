# Live control instructions

These are repository-controlled literals. The owner goal, revision and optional note are inserted separately; no parent conversation history is imported.

```ts

/** Literal instructions added by the interactive Program, after the owner's goal. */
export const peerInstructions =
  "Work with the other peers through ordinary shared files. Preserve user edits. Do not start or manage another team. Do not commit, reset or merge unless the owner explicitly requests it.";
export const continuationInstructions =
  "Continue remaining work. Record checks and exit codes, remaining work and blockers in SWARM-EVIDENCE.md. State clearly when complete or blocked. Mention peer names for specific remaining items; otherwise one available peer rechecks the remaining work. Pause when blocked.";
/** Private status text. Native final answers are never persisted by the control service. */
export const completionSummary =
  "Turn completed; verify the resulting files and checks.";


```

# Plugin Skill

---
name: swarm
description: Start or manage bounded background peer work from an existing Codex conversation. Use for a team, a Swarm, concurrent peers, reconnecting to an earlier Run, or changing its goal and members.
---

# Start a team from this conversation

Check the actual project and its uncommitted files. Use `swarm_list` before starting, confirm the returned cwd, and inspect a matching Run before retrying. A sibling Git worktree is a separate project. Explain any ambiguous matches. Keep this conversation available to the user.

Transfer a concise goal with prior findings, allowed edits, verification, constraints and a finite `timeMs`. Include the relevant context directly in the goal. Never transfer credentials or the whole conversation. Follow the user's member limit and active-turn concurrency separately. The default strategy is FreeSwarm, with the same goal and ordinary shared files. Do not assign roles or impose a task graph unless requested.

Call `swarm_start` with `requestId`, `goal`, `timeMs`, `count`, `maxAgents` and `maxConcurrent`. `swarm_create` starts empty. Save the launch receipt immediately. A launch ID can exist during preparation. A Run ID appears only when the Host creates the Run. Return the actual receipt, configured limits and project mode promptly. Do not poll while the user keeps working. Do not promise automatic notifications.

If the plugin was installed after this conversation began, keep this conversation and use the CLI here when execution is available.

```sh
anyswarm swarm start --request-id OWNER_CHOSEN_ID --goal "GOAL_AND_CONSTRAINTS" --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4
```

The plugin MCP and CLI discover the same background owners. Plugins become available in new Codex sessions after activation. Starting a new conversation is unnecessary for the CLI fallback. Check `anyswarm --version` and `anyswarm swarm --help` if PATH or protocol is wrong. Native work uses the trusted local Codex login by default. The Host must support its supervisor and background lifecycle. Report missing login, sandbox or host capability visibly.

Use the launch or Run ID from the receipt for subsequent commands. Mutations require a stable `requestId`. Retry the same action and arguments with that same ID after an uncertain response. A retry returns its existing pending or confirmed receipt. Changing the arguments under the same ID conflicts. Do not replay an unknown effect with a new ID.

- `swarm_list` discovers this project's Runs. `swarm_inspect` reports current counts, changes, revisions and remaining work time. A final snapshot remains available after owner exit. An unreachable owner is read-only and may have unresolved writers.
- `swarm_spawn` adds peers using the latest goal. Report partial admissions individually.
- `swarm_send` broadcasts with `expectedRevision`, or targets `member`. Extra information goes to an active local Codex turn when its activation and native turn are known, otherwise it queues for the next turn. Receipt admission does not prove completed work.
- For withdrawing scope, send `redirect: true`. The owner retires stale work and confirms stopped writers before replacement. Describe already-written files and any unknown stop. Never undo user edits automatically.
- `swarm_interrupt` requires the exact `expectedTurnId` activation observed in inspect. It leaves the member available. `swarm_stop` retires one member. `swarm_close` fences dispatch and stops the Run, including preparation. Check the final report and unresolved resources.

Continued work is opt-in with `continue: true`. Its Program checks `SWARM-EVIDENCE.md` and pauses after two rounds without a changed evidence digest. Idle means waiting, not progress. See [strategies](../../../plugins/anyswarm/skills/swarm/references/strategies.md) for practical goals. Verify actual files and commands after work stops. Attribute changes against the user's original dirty baseline, distinguish stale checks and include retained-file location, exact results and remaining writers. Do not automatically commit, reset, merge or delete projects.

Member sessions must not invoke these management tools recursively. Peers do not receive the controller's token or registry. Follow the Host's actual sandbox and permission ceiling. Prompts alone do not enforce file restrictions.
