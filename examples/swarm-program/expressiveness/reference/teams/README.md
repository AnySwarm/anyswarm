# Task-enabled Agent Teams

This Program implements documented Task-enabled Teams behavior using public AnySwarm interfaces. It does not constitute a Claude Code black-box comparison. Task failure retry and unchanged-state waiting policies are explicit local choices.

`teamsTrial` supplies task state, authorization, atomic claims, preassignment without bypassing dependencies, durable private append and automatic recipient delivery. Endpoint-local claims are serialized with their receipts; they are not a Host-managed SQLite claim transaction. An idle recipient receives addressed messages through its next activation input; a busy recipient receives them at a tool-result boundary. No inbox polling operation is required. For native deployment, `teamSessionProfile` in `profiles.ts` captures the actual final answer or native failure at the session boundary and appends an addressed Lead notification; use this profile for native deployments; the Controller never invents final text from structural settlement facts. Shutdown is a negotiation: a refusal leaves the member live, while only a response to a pending Lead request can approve shutdown. The reusable profile records the actual approving activation at settlement; the Program matches that activation’s structural settlement fact, confirms its stop, then removes it from the live set. Unsolicited approvals, Lead self-shutdown, and member shutdown requests are rejected. A refusal requires a reason and leaves tasks and membership intact.

Both Programs mount `team` with `ownership: 'attached'` and return `attached: {team: factory}` alongside an empty `managed` map. Deploy them with `createHost({profiles, attached: trial.attached})`. The attached endpoint owns application task, mailbox and delivery-cursor state; no Host-managed transaction performs filesystem writes or application callbacks. Host write replies retain the attached contract’s `unverified` effect. This endpoint does not claim Host commit fencing or ordered Medium subscriptions; the Program observes run facts and explicitly schedules addressed inputs.

Every attached invocation binds its `operationId` to the Medium identity, principal, generation, operation and canonical input. An identical retry returns its saved response without repeating a claim, message append, cursor drain or final delivery. Reusing an ID with different input or identity rejects with `CONFLICT`; an unknown ID resolves as unknown. The receipt lookup confirms only operations recorded by this endpoint. Read results use `effect: 'none'`; writes return `effect: 'unverified'` even when the endpoint has committed its own state.

With a directory, tasks, private mailboxes, consumed prefixes, live/shutdown state, final delivery and receipts are stored together in private `team-state.json`. Each synchronous application operation stages its changes in memory, writes and fsyncs a private temporary file, atomically replaces the snapshot, then fsyncs its directory before acknowledging. A failure before replacement restores the prior state and leaves no confirmed receipt. A failure after replacement preserves the published state but withholds success; receipt lookup retries durable publication before confirming. Reopening the same roster reloads the state and receipts, so a lost reply can resolve without replay. Without a directory, the endpoint is explicitly process-local and receipts disappear with the process. The endpoint supports one owning process; it does not implement cross-process coordination, distributed claims or full Program/session recovery. Old per-file task/mailbox layouts are not imported.

`teamsLiveTrial` supplies a separate reusable four-seat report-tool workload:

```ts
import { teamsLiveTrial } from './live.js';
const trial = teamsLiveTrial({
  material: [
    { field: 'engineState', expected: 'stopped' },
    { field: 'leaseState', expected: 'released' },
  ],
});
```

The caller selects backend, model, environment and budget through the deployment runner. Trial construction starts no models. Lead creates the task graph and can preassign the final integration while blocked. Independent teammates implement the parser and generic validator. The resource reader's private brief contains the concrete fields and expected values; it must send them directly to the integration writer. Lead cannot read private briefs or implement partial tasks. The writer combines actual received material with predecessor source, writes and tests `report.mjs`, completes with exact source in `result.source`, and directly notifies Lead. Lead observes the completed artifact and calls `team_deliver`.

The final standalone Node ESM command reads one JSON object from stdin. It prints `missing` and exits 2 when a required field is absent. Otherwise it prints `ok` when all fields equal their expected values, or `pending` when any differs; both exit 0. There are no runtime package dependencies or network calls in this report tool. Optional artifact collection reads `report.mjs` from the stopped writer's workspace.

The engineering driver uses the native Codex ELF connected only to a local controlled Responses endpoint for T04–T07. Recipient observations are extracted from requests generated by that real native client, including preserved infrastructure tool output, failed append/recovery, final-answer/error notification and shutdown agreement/refusal. The native worker exposes a failure code rather than the upstream request text; by default the profile forwards that code. A trusted gateway may supply an explicit public diagnostic. The controlled T06 gateway exposes its actual recorded error only for its single failing sender. Every run exports its Host Record and checks stop/release. `FIDELITY_CODEX` identifies the configured native ELF; absence is an explicit blocker. This is controlled local transport evidence, not external inference.

T08 ends idle activations, observes a stable interval without extra starts, then sends private material and observes only the intended member resume. T09 builds the executable inside the actual recipient activation from material received through the team tool and independently executes it against complete, pending and missing inputs. Fixed task names and field names are not embedded in the state machine; renamed fixtures exercise the same operations.

Focused tests are `teams-state.test.ts`, `teams-lifecycle.test.ts` and `teams-live.test.ts` under `test/cutover/fidelity/`. Fidelity CLI runs retain actual private requests and artifacts only in ignored experiment directories. A successful controlled fixture cannot be reported as a paid model's independent delivery or a Claude Code product-side observation.

The controlled and live Controllers reserve the unread prefix before activating
an idle recipient. FULL releases the reservation and allows one fresh attempt.
Only the accepted turn's settlement acknowledges that prefix. On interruption
the serialized pending batch remains unknown. A reopened workspace blocks
automatic replay until the caller reconciles the exact receipt. Inspect the
native request to determine what reached the client. Run the focused
`teams-recovery.test.ts` and installed T05 to exercise these boundaries.
