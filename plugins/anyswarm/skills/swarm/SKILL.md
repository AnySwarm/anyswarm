---
name: swarm
description: Start or manage an AnySwarm run when the user asks for a swarm of coding agents, background peer sessions, or a change to a running swarm.
---

# Run FreeSwarm in this project

Use the AnySwarm tools from the original conversation. Never start another swarm from a member session. Starting or adding peers can incur model usage and change files. Stay within the user's scope, permission limits and budget.

## Choose a strategy

Follow an explicit choice. Otherwise pick the best fit for the authorized task and name it. These recipes use ordinary tool arguments. Do not send a mode field.

- **free** for open exploration. Start peers together with the same goal.
- **repair** for a bug. Create an empty run, then spawn a reproducer and a reader tracing the cause. Assign one writer after reproducing the failure.
- **compare** for competing solutions. Create a run and spawn each hypothesis in a separate worktree with the same verification command.
- **review** for an audit. Create a no-edits goal and spawn separate reviewers for contract compliance and failure recovery. Request file references and reproduction steps. A no-edits prompt does not constrain permissions.

In Claude Code use the plugin-prefixed MCP tools with these suffixes. Claude Code is the caller. Its model and login do not transfer to peers. For Orca-managed workers use backend `orca` from the current coordinator with shared files only.

## Launch

1. Check the working directory and current changes. Call `swarm_list` without arguments first. Confirm its `cwd` matches the intended directory and check for a previous launch before retrying. If the paths differ, avoid mutating tools on that connection. Use `anyswarm swarm --help` and the CLI in the intended directory instead.
2. Call `swarm_start` with a concise `goal` covering the task, constraints and how to check the result. Use `count` for initial peers and `maxAgents` for the concurrent limit. Convert a requested duration to `timeMs`. A `maxTokens` limit relies on backend usage reports and may overshoot. Do not convert a monetary budget into tokens without an agreed rate.
3. By default Codex peers receive the same goal, work directly in the current directory and organize their own collaboration. Preserve user changes and avoid editing the same files as the peers. Choose `workspace: "worktree"` for independent alternatives with Codex or Pi. Check each copy's starting point before comparing results. A sandbox uses private copies. Use alternate backends only when requested.
4. Return the run ID and actual limits promptly. Let the user continue working. Avoid busy polling and never promise automatic notifications.

## Adjust an active run

- Use `swarm_list` with the run ID for status and `swarm_inspect` for one member. Use IDs from the receipts.
- Add peers with `swarm_spawn`. For a custom plan, begin with `swarm_create` and add members selectively. See [examples](references/strategies.md).
- Send a change with `swarm_send`. Omit `member` to broadcast. Distinguish accepted input from a completed action. If the user needs work to cease, interrupt the affected member and confirm its state.
- Use `swarm_interrupt` to halt the current turn, `swarm_stop` to retire one member or `swarm_close` to end the run. When retrying a change that carries a `requestId`, reuse it with identical arguments.

## Deliver

Check the actual files and rerun relevant tests against the latest constraints. Summarize the combined result, pending changes, verification gaps and whether sessions remain open. Keep unreviewed worktrees intact. Never assume a stopped session undid its changes.
