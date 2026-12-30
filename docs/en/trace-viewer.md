---
title: Inspect Program records
description: Inspect Program records · AnySwarm Program SDK
section: PROGRAM SDK
order: 10
---

The website replay above is historical. For current Programs use `anyswarm inspect record.json` and `anyswarm verify record.json`. The live API supplies `readOnly(handle).snapshot()` and `watch`. The offline API supplies `openRecord(bytes).history()` and `verify()`. A partial history may be inconclusive. A consistent history says nothing about the quality of a model answer. See the [quickstart](quickstart.md).

## Check setup failures

Use the local [Run handle](swarm-program.md) to inspect `report.problem` and `report.inventory` when present. Match the reported operation to the cleanup outcome. A trace gap can hide diagnostics. Keep independent evidence of Git commits or other external effects.

For a write with a lost response, read the live report's `operations`, locate the subject, generation and turn, then use `run.lookup({ operationId })` and `run.reconcile()`. The live report includes up to 256 completed operations and pending work. `operationCount` counts attempts. `pendingDeliveries` lists recipient turns whose application mailbox prefixes remain reserved. A complete trace can record an interrupted recipient. Never infer consumption from a successful dispatch. [Agent setup](agents.md) describes status queries.


For interactive progress use `anyswarm swarm inspect --client my-review`; offline `inspect/verify` still analyze exported structural records. A completed native turn is not business verification. Handoff must include observed changes from the dirty baseline, independent checks/exit codes, stale results and remaining writers/resources. [Live guide](live-swarm.md).
