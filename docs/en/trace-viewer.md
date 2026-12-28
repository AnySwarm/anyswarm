---
title: Inspect Program records
description: Inspect Program records · AnySwarm Program SDK
section: PROGRAM SDK
order: 10
---

The website replay above is historical. For current Programs use `anyswarm inspect record.json` and `anyswarm verify record.json`. The live API supplies `readOnly(handle).snapshot()` and `watch`. The offline API supplies `openRecord(bytes).history()` and `verify()`. A partial history may be inconclusive. A consistent history says nothing about the quality of a model answer. See the [quickstart](quickstart.md).

## Check setup failures

Use the local [Run handle](swarm-program.md) to inspect `report.problem` and `report.inventory` when present. Match the reported operation to the cleanup outcome. A trace gap can hide diagnostics. Keep independent evidence of Git commits or other external effects.
