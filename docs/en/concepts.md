---
title: The collaboration model
description: The collaboration model · AnySwarm Program SDK
section: PROGRAM SDK
order: 3
---

A member can be idle for most of a Run. An activation occupies one execution permit. Waiting members should subscribe and return, since waiting inside a turn still holds a permit.

Each subscriber has its own acknowledged prefix. A notification is a hint. `changes` reads a page and `ack` advances the cursor using that page's proof. If work must have one winner, implement a claim in a [managed Medium](services.md). An acknowledgment does not validate the business result.

A monitor can observe `readOnly(handle)`. A lead that reasons about tasks is an Agent. A trusted policy that needs to intervene across the Run can use `controller` inside [the Program](swarm-program.md).

## Can the old owner overwrite a replacement?

In [the claim example](../../examples/swarm-program/claims.ts), A owns the draft and the index. B replaces A on the draft alone. Revoking all of A's access would also break the index. Checking identity alone would let B write using obsolete work.

The Medium checks the task's current owner, epoch and submission state inside one transaction. Core supplies trusted identity, atomic receipts and commit-time authorization. The application decides who can take over and what counts as done. A subscribes and returns its permit before waiting for a change. The [tests](../../test/cutover/claims.test.ts) exercise one and two execution permits.
