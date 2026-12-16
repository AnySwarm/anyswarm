---
name: swarm
description: Choose a collaboration strategy and manage Pi peers using AnySwarm when the user asks for a swarm or parallel work.
---

Use the `anyswarm` tool in the original Pi session. Never delegate from a member. Call `list` first to verify the project and avoid duplicate starts. Respect the user's scope, timeMs, maxAgents and maxTokens. Peers use the current model and may spend tokens and edit files.

## Choose a strategy

Use the user's choice when specified. Otherwise name the strategy and explain why it fits. Apply it through tool calls. Do not pass a mode field.

- **free** for exploratory work. Use `start` with the common goal in `text`. Peers share files by default.
- **repair** for a reproducible bug. Use `create`, then `spawn` separately with the same run ID. Ask one peer to reproduce the failure and another to trace the cause without edits. Use `send` to assign a single writer after confirming the failure.
- **compare** for incompatible solutions. Use `create`, then separate `spawn` calls with `workspace: "worktree"`, one hypothesis each in `text`. Verify identical starting files and run the same checks before choosing a candidate. Keep candidates for review.
- **review** for an audit. Use `create` with a no-edits goal. Spawn separate readers for contract violations and failure recovery. Require file references and a reproduction. This instruction does not enforce read-only permissions.

Users can refresh the status snapshot with `/swarm-status [run]`. Use `inspect` with run and member to collect evidence. Broadcast changes with `send` or specify one member. Check delivery separately from completion. Use `interrupt` to halt a turn, `stop` to release a slot and `close` to end a run. Verify outputs yourself and report remaining work. Avoid busy polling.
