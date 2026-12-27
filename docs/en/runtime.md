---
title: Operate a Run
description: Operate a Run · AnySwarm Program SDK
section: PROGRAM SDK
order: 5
---

Use `createHost(options)` and `start(program, input, limits, request)`. Use fresh logical request IDs for new operations and preserve the same ID and parameters on retries. A Host shares preparation and cleanup capacity across Runs. Each Run has its own activation limits.

Use `snapshot(agent)` to obtain the current activation. With explicit `externalControl`, `interrupt(agent, activation, request)` targets only that turn and `stopAgent(agent, request)` retires the member. A pending receipt does not prove termination. Input is a separate opt-in. See [compatibility restrictions](../architecture/30-swarm-program.md#eligibility-and-ownership) before choosing durable mode.

Reusing an interrupt request ID returns its original receipt. To try again after an inconclusive attempt has settled, use a new ID with the same live activation. The Host fences the turn immediately and shares `maxCleaning` across interrupts and writer stops. Interrupting a parent cancels its queued child allocation.
