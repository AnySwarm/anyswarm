---
title: Agents, Profiles and Codex
description: Agents, Profiles and Codex · AnySwarm Program SDK
section: PROGRAM SDK
order: 7
---

Map each role to a Provider and Executor. A trusted script may call the scoped AgentPort directly. A supervised process sends JSON lines. An optional [Codex session](../../examples/swarm-program/codex.ts) resumes a read-only thread per member across revisions and writes the answer to a fixed authorized topic. It uses the configured external account and can incur charges.

The [deployment guide](../architecture/31-program-cutover.md) explains isolation, artifact and model budget limits.

The two-reviewer example collects each reviewer’s replies across pages. A page is limited to 64 KiB. While `hasMore` is true, pass `through` as the next `after` cursor and use a new request ID.

[Tool-enabled sessions](expressiveness.md) let a member call authorized operations during its turn and use the results. Choose Codex, Pi, DSH or FreeHand, supply a model route and attach the execution environment separately. The existing read-only Codex adapter keeps its fixed output contract.
