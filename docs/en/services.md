---
title: Medium semantics
description: Medium semantics · AnySwarm Program SDK
section: PROGRAM SDK
order: 6
---

Use `m1.stream` for ordered changes. With `ManagedDefinition`, local synchronous code reads and writes keys in one topic and may append one change. An append triggers listeners after commit. Never call a remote endpoint in that transaction.

For an externally owned endpoint use `AttachedMedium` or the [HTTP adapter](../../src/http/index.ts). External writes are unverified or unknown until reconciled. A connection close cannot retract a request. The Host cannot subscribe to an external endpoint as if it were the local journal.
