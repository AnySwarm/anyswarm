---
title: Build a Swarm Program
description: Let Medium commits wake agents, bound concurrency and inspect a Run without a controller loop.
section: CORE BUILDING BLOCKS
order: 2
---

A **Swarm Program** defines the initial members, permissions, wake conditions and completion rule. Once `setup` returns, the host schedules work until the Run ends. Keep the host process alive. The optional `controller` adds application policy. Closing an observer has no effect on delivery.

## Start two script members

Use a development build with the author API. This trusted local example needs no model credentials.

```ts
import { startSwarm } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const peer = {
  provider: localProvider(),
  executor: scriptExecutor(port => console.log(port.cause)),
};
const run = await startSwarm(
  { profiles: { peer }, timeout: '30s', until: 'initial-turns' },
  async swarm => {
    await swarm.spawn({ name: 'peer', count: 2, profile: 'peer', prompt: null });
  },
);
await run.ready();
console.log(await run.result());
```

`count` returns a list, even for one member. Omit it for a single Member. An omitted prompt leaves the member idle. An explicit `null` queues one input. The fixed completion rule requires one initial turn per member and waits for every successful settlement. Omit `until` for a passive Run and call `run.stop()` when the application has verified its own result. Use `planSwarm` with the same arguments to see the resolved budget before setup. Deployment profiles own the executor, workspaces and maximum grants. This path supports in-process policies only.

## Try a handoff

Use a build containing the M1 subpaths and Node.js 22.19 or newer. This TypeScript example uses trusted in-process scripts and a local SQLite Medium. It needs no model credentials. See the [Swarm Program example](../../examples/swarm-program/index.ts) for a multi-agent version.

```ts
import { defineSwarm } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';

const id = (requestId: string) => ({ requestId });

const program = defineSwarm<string>({
  name: 'handoff',
  async setup(env, input) {
    const board = await env.mount('board', {
      adapter: 'm1.stream', ownership: 'owned', config: { topics: ['work', 'done'] },
    }, id('board'));
    const reader = await env.spawn({ name: 'A', profile: 'reader' }, id('reader'));
    await env.bind(reader, board, [
      { topic: 'work', ops: ['read', 'subscribe'] },
      { topic: 'done', ops: ['append'] },
    ], { requestId: 'grant', ifVersion: 0 });
    await env.wakeOn(reader, { source: { medium: board, topic: 'work' }, after: 'now' }, id('wake'));
    await env.finishOn({ medium: board, topic: 'done' }, id('finish'));
    await env.invoke(board, 'append', { topic: 'work', data: input }, id('seed'));
  },
});

const executor = scriptExecutor(async port => {
  if (port.cause.kind !== 'change') throw Error('Unexpected input');
  const wake = port.cause.wake;
  const page = await port.changes(wake, { limit: 1 });
  const item = page.items[0];
  await port.invoke(wake.source.medium, 'append',
    { topic: 'done', data: { source: item.id } }, id('complete-' + item.id));
});

const host = createHost({ profiles: { reader: { provider: localProvider(), executor } } });
const handle = await host.start(program, 'Review this draft', {
  maxMembers: 1, maxConcurrent: 1, maxActivations: 4, maxQueue: 2,
  maxSubscriptions: 1, maxRedeliveries: 1, turnMs: 5_000, deadlineMs: 10_000,
}, id('run-1'));
const report = await handle.result();
const record = openRecord(await handle.exportRecord());
console.log(report.outcome, report.resources, record.verify().verdict);
```

The seed is committed during setup. Dispatch waits until the initial bindings, subscription and completion rule are in place. The reader publishes a reference to the input it received. The first `done` commit closes the Run and cancels the subscription. No further acknowledgement is required in this terminal case.

## Wait without holding an execution permit

1. Declare a subscription with `wakeOn` or let an authorized agent use `wakeOnSelf`. Use `now` to follow new commits, `beginning` for the full history or a cursor from `readTopic` to continue after a known position. A truncated history yields `GAP`.
2. Return from the current turn. The agent stays resident and the next eligible member may run. If nobody supplies initial input or commits a change, the Run can sit idle until its deadline.
3. On a change, read the issued window with `changes`. For a continuing consumer, process a complete page, then call `port.ack(wake.subscription, page.proof, id('ack-' + port.activation.id))` and return. Use a distinct acknowledgement ID per page if handling several pages per activation. Missing progress can lead to redelivery and eventually a blocked subscription. Reuse a stable business request ID for the same work across deliveries.

A burst advances one high-water mark per subscription. The host rotates eligible members and reasons, keeps explicit inputs in order and permits one active turn per member. `maxMembers` bounds resident capacity, including pending allocations. `maxConcurrent` limits active turns. `maxQueue` limits ready work and excess explicit inputs fail with `FULL`. `maxActivations` counts actual dispatches, including retries. Provider token and monetary budgets are separate.

## Delegate and inspect

- A binding replaces the complete grant for one agent and Medium. Use `ifVersion: 0` initially, then the version returned by the previous update. Revoking access invalidates old subscriptions. Register a new subscription to resume.
- To let an agent create a helper, enable `delegable` on the helper Profile and register a named `env.delegate` rule during setup. The issuer can call `port.spawn`, `port.bind` with a named preset and, if allowed, `port.startChild` once. The host enforces the direct-child scope and cumulative creation limit.
- Import `readOnly` from `@anyswarm/core/run`, create `const view = readOnly(handle)`, and give observers only the view. It exposes `snapshot` and `watch`. Read `const snap = await view.snapshot()`, then follow the Run with `view.watch(snap.target, { after: snap.cursor })`. Observation cursors have a separate scope from Medium positions. For offline inspection, `openRecord` can report `inconclusive` when evidence is missing.
- Check execution, resources, artifacts and evidence separately in the report. An unknown stop retains the permit. For a pending cleanup call `handle.reconcile` with a new request ID. When a write reply is lost, query its operation via `lookup`. Managed writes store the receipt with the change. Attached endpoints may leave the effect unknown.
- Set a private host `directory` for on-disk receipts and review records. `reopenForReview` supports inspection after restart. It does not resume live workers. The built-in adapters provide no OS isolation.

## Review a stored Run

Save `handle.run` and use the same private directory when calling `host.reopenForReview(savedRun)` after restart. Use `lookup({ operationId })` to identify the Medium, receipt and version of a committed write. The journal retains operation identities after the stream trims older changes. Keep the SQLite file private. Share only the redacted export and choose public-safe topic names and version labels.

If the archive is missing, `reconcile` can recover a recorded outcome, selected change reference and outstanding resource identities. Execution remains unknown and evidence partial. Conflicting archived decisions yield `CONFLICT`. For an exported record, inspect `record.verify().gaps` to distinguish a missing causal link from a contradiction such as a pending resource reported released. The exported capabilities describe checks on individual members and mounts. Inspect their facts before relying on a particular guarantee.

## Migrate an existing program

Move initialization from the old Harness into `setup`. Move optional policy into `controller`. Replace long polling with Medium subscriptions and explicit acknowledgement. Configure Provider and Executor per Profile in `createHost`. Import the Program types `Profile` and `StopReceipt` from `@anyswarm/core/run`. The package root uses those names for the sandbox Runtime. Use the Handle for external control and the independent Reader for analysis. Existing services need a managed transaction handler or an attached adapter with explicit effect semantics.

## Run a trusted local process

On Linux with Python 3.9+ at `/usr/bin/python3` and kernel pidfd support, import `directoryProvider` and `processExecutor` from `@anyswarm/core/process`. Give both the same private directory. The executable must be trusted. It receives a JSON line with the activation, cause and bindings and may request scoped tools in subsequent lines. After stopping, check the execution and lease states separately. Missing writer evidence keeps the lease pending.

```ts
const root = '/srv/anyswarm/private';
const worker = {
  provider: directoryProvider({ root }),
  executor: processExecutor({ root, command: '/opt/swarm/worker' }),
};
```

See the [process specification](../designs/swarm-program/M2a.md) for the line protocol, Codex probe and deployment limits.

### Resume a versioned autonomous Run on one machine

Use `createHost({ profiles, directory, version: 'pipeline-v1', durable: true })` only for a fixed topology. Keep the Run reference and give the replacement Host the same private directory, version, resources and adapters. Call `await replacement.recover(run, { requestId: 'takeover-1' })`. Use the handle for `resumed`, inspect the report for `terminal`, or investigate `pending` without starting a second Run. A busy owner produces `CONFLICT`. No controller, dynamic delegation, external operator input, artifact publication or Codex billing replay is supported in this mode. Use stable business keys for repeated writes. See the [recovery specification and SIGKILL tests](../designs/swarm-program/M2b.md).

### Share model admission between Hosts

Import `createModelGateway` from `@anyswarm/core/gateway`. Create one pool per shared budget, pass its `pool.executor(script, { aliases })` to each participating profile, and expose only `pool.view` to observers. Reconcile uncertain operations with the original provider. A separate process, a direct HTTP call or a CLI outside this pool is outside its limits. The gateway keeps its state in memory, so it cannot join durable recovery. See the [configuration, fault cases and server probe](../designs/swarm-program/M3.md).

### Verify coordination under faults

From a checkout after `npm run build`, run `npm run test:m4` for the gated cases. To retain a report, create `experiments/`, run `npm run --silent eval:infra -- --readers 4 --changes 100 --permits 1 > experiments/infra.json`, then `npm run --silent eval:infra -- --verify experiments/infra.json`. Compare the same workload with and without application-managed retries, deduplication and grant checks. Inspect misses, duplicates, revoked writes and resource inventories separately from latency. See the [experiment protocol and Linux measurements](../designs/swarm-program/M4.md).

A managed commit refreshes only subscriptions to that exact Medium and topic. The scheduler continues to reconcile missed notifications and rechecks authority at dispatch. This does not change the acknowledgement or retry contract. See the [before and after protocol](../designs/swarm-program/M4b.md).

## Observe an exact turn and publish a managed view

Keep the Activation returned by `activate`. From `@anyswarm/core/build`, use
`activationStatus(controller, turn)` for a snapshot, or
`await waitForAny(controller, [turn], { signal: controller.signal })` to wait
through observation gaps. Handle failed, cancelled and unknown explicitly.
A dispatch attempt spends a slot. Executor acceptance alone cannot prove that
a client received input or wrote the requested output.

For a shared in-memory view, import `managedState` from
`@anyswarm/core/adapters`. Create a cell once per store. During a managed
write, copy `cell.value`, edit that copy, persist bounded records using
`tx.put` and call `cell.stage(tx, copy)`. The latest staged reference becomes
visible only after commit. Never edit the published object in place. Rebuild
it from durable records if your application supports recovery. Only an explicit
retry of a confirmed managed FULL or UNAVAILABLE rollback can reuse the same
request and operation after rejection. See [execution semantics](../architecture/30-swarm-program.md).

## Continue a policy

Pass a Policy object with `name`, `setup` and `onEvent` for serial decisions. Declare `tickMs` for a shared clock or `changes: [board]` for a source that publishes explicit changes. A state-only write never sends a hint. Recheck domain state after settlement. The Host serializes callbacks independently of diagnostic observation.

Use `await s.input(member, value, { ifIdle: true, key: version })` for one outstanding update per member. Busy calls return null. A repeated key for identical in-flight or last confirmed work returns the original Turn. New work needs a new key. Trusted inbox adapters can pass a token from `s.delivery(receipt)`. They must verify the recipient, cursor and prefix at reservation. A failed delivery can require reconciliation. See the [Teams policy](../../examples/swarm-program/expressiveness/reference/teams/delivery.ts) and the [Host contract](../architecture/30-swarm-program.md).

Run and turn budgets use elapsed Host time even when the policy clock is paused or a local script repeatedly awaits tools. Expiry fences new calls. Check the original operation ID for a write already sent. A late success cannot complete an initial batch.

Keep `reserve` synchronous. A returned Promise, uncertain reservation or failed rollback keeps the Turn pending and unresolved. Retry only after a definite refund. On external shutdown both running and queued manual ticks reject with `CLOSING`. A tick that successfully finishes its Run resolves.

Concurrent inputs with an identical key share the admission result. A registered reservation alone cannot return a successful Turn. If reservation fails or rollback remains uncertain, repeated inputs retain the original identity and fail. A later original tool response cannot downgrade an external write already confirmed by status lookup.


The built-in interactive Program is available through `anyswarm swarm`. Its owner reuses this same Host, dynamic Policy and Handle; it adds no second scheduler. Continued work consumes changed evidence after settlement, pauses on blockers/two unchanged rounds and sends no paid polling. [Live guide](live-swarm.md).
