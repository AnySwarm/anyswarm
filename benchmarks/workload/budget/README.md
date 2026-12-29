# Controlled budget checks

These modules exercise the proposed request and fee ledger with fixed local responses. The API accepts `traffic: 'controlled'` and `authorization: 'simulation-only'`. Any model mode is blocked. There is no provider configuration loader or integration with `trialRoute`.

`BudgetLedger(path, plan, planDigest(plan))` creates or reopens one SQLite ledger. The digest pins all configuration fields. A different plan cannot reopen the same ledger. `BEGIN IMMEDIATE` serializes request and cost admission across processes. Each reservation commits before a mock request can be sent. The composite identity is campaign, arm, exchange and physical attempt. An exchange permits at most three sequential attempts. Reusing a reservation cannot send again, and settlement changes accounting once.

Every amount is a nonnegative safe integer in fictional units. In `worst-case` mode each request reserves its declared independently established upper bound, limited by the plan. Settlement releases the unused part. `dedicated-quota` models a separately enforced arm quota by reserving the entire arm cost limit from the campaign before its first request. The reservation stays held until all requests have been accounted for and the caller confirms cleanup. The boolean `quotaEnforced` is a simulation input. This module cannot establish a real provider quota or price bound.

An unknown response preserves its reservation and freezes new admission across reopen. Explicit reconciliation may settle the identity. Admission resumes only after `resumeAfterReconciliation()` finds no remaining unknown identity. A process exiting after reservation leaves the attempt and cost held. It cannot reset the ledger, reclaim the request count or replay the same identity. A different arm can start only after earlier arms finish and cleanup is confirmed. `stop()` closes future admission while allowing accounting of already sent requests. The persisted deadline is an absolute simulated clock boundary. Tests supply a deterministic `nowMs`. Real deployments would require the independently enforced cutoff and watchdog described by the specification.

`startMockUpstream()` binds a new HTTP server to numeric loopback and returns an opaque instance registered by the module. `simulateAttempt()` accepts only that instance. It has no URL option. Reservation occurs before its single fetch. Redirects, malformed replies, aborted requests and invalid costs cannot establish settlement. An aborted or failed request becomes unknown. The server ledger records the exact submitted identity for independent counting. Tests use constant numeric replies and explicit gates. No model service is addressed.

Run the direct checks from the repository root.

```sh
node --test benchmarks/workload/budget/budget.test.ts
```

The checks include the three fixed specification examples, a four-process race for one remaining request and monetary allowance, a process exit immediately after durable reservation, unknown accounting after reopening, duplicate settlement, retries, declared cost modes, arm ordering, deadline and shutdown, changed plan rejection, missing authorization, unknown cost mode, and lost mock replies. The simulation demonstrates C07 ledger behavior. Actual model egress protection and D2 remain `NOT_RUN` under the current zero-inference authorization.

Implementation choices are recorded here for review.

| Choice | Alternative considered | Reason |
| --- | --- | --- |
| SQLite transaction before mock fetch | In-memory counters with a JSON checkpoint after fetch | Concurrent workers and process exit need one durable admission point. |
| Three-part request context plus physical attempt under campaign | A single retried request counter | Retries must consume the allowance while settlement and replay remain unambiguous. |
| Whole-arm cost hold in quota mode | Release unused balance after each response | The dedicated quota remains reserved until the entire arm is reconciled. |
| Opaque local mock instance | A caller-supplied loopback URL | A numeric loopback address can also host a model gateway. The mock factory ensures these checks only address the server they create. |
| Persist unknown state until explicit resume | Automatically resume on a late response | The caller must inspect the current ledger and complete accounting deliberately. |
