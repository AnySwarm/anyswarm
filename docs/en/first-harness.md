---
title: Change the team in a Program
description: Change the team in a Program · AnySwarm Program SDK
section: PROGRAM SDK
order: 4
---

Start with [the complete program](../../examples/swarm-program/cli.ts). Its default export assembles the team. Its named `options` supplies the transaction and reader behavior. Its `limits` sets resource bounds. The loader calls the Host exactly once.

1. Change `readers` to four and keep two permits. The same transaction now waits for four distinct submitters.
2. Remove one reader's subscribe grant. Setup cannot create that subscription. No turn may run before setup succeeds.
3. Study [delegation and monitoring](../../examples/swarm-program/patterns.ts). Only a named issuer may create a direct child within its template. Pass work through media.

See [Program authoring](swarm-program.md) for a complete walkthrough.
