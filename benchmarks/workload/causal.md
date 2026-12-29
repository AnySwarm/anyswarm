# Offline timing and replay checks

`causal.mjs` has no network or filesystem access. Its small mathematical operations are independent implementations of the design's fixed examples. `causal.test.ts` checks the 16 non-budget vectors in `cases.json`, malformed inputs, missing evidence and controlled interventions. The budget tests cover the other three vectors.

`path(row)` accepts the design's `[id, duration, parents, release, removableWait]` steps and target. It validates the entire graph, including unused branches, and evaluates a topological order. The result is `[originalEnd, changedEnd, difference]`. Unknown parents give `INCONCLUSIVE`, a cycle or malformed time gives `INVALID`. Release times and dependencies remain fixed. The result is a mathematical counterfactual, with historical applicability established separately by `replay`.

`union({spans})` measures the union of half-open intervals. Nested and concurrent waits contribute wall time once. Reversed, infinite and negative boundaries are invalid. `opportunity(row)` gives an observed duration only on comparable complete clocks, a lower bound for right censoring, and unknown for gaps or cross-clock evidence. An explicit rejection gives `failed`. `burst({stream})` measures ordinary list runs and list runs interrupted by recorded I/O. Gap, turn and other operations end a run. With incomplete I/O observation, pass `ioComplete:false` and the strict value is null.

`attribute({from,to,gap})` recognizes five measured boundary pairs. It requires matching Run and operation or object identities, matching member context and version, comparable clocks and valid order. The pairs cover object-ready to policy-eligible, native-queued to native-begin, host-queued to host-accepted, service-begin to service-end, and recipient-presented to recipient-confirmed. Missing ingress, a different clock, a different identity or a gap leaves the interval unknown. An arbitrary gap between events has no attribution.

`replay(selection, source?)` validates a supplied pair of fixed traces and one wait reduction. It returns a verdict without running an Agent, evaluating arbitrary code or making requests. The committed `replay-selection.json` is synthetic. Its first branch ends at 130 ms, its independent branch ends at 120 ms, and their 10 ms check ends at 140 ms. Removing the first branch's 40 ms queue wait moves the final join to 120 ms, so the endpoint improves by 10 ms. The other fixed example in `cases.json` demonstrates a 40 ms reduction with zero endpoint benefit.

A selection contains these fields.

| Field | Meaning |
| --- | --- |
| schema, traffic | Version 1 and controlled mode |
| origin | Synthetic, or historical with datasetDigest and selectedEventIds |
| precisionMs | Measured tolerance from 0 through 1 ms |
| target | Node producing the independently checked artifact |
| change | One attributed cause and the exact reduction in that wait |
| baseline, candidate | Two traces with the same Run, clock, workload, identities, dependencies, rule gates and artifact |
| trace.events | Unique IDs, one clock and timestamp per event, structural identity and version |
| trace.nodes | Unique node IDs with from/to event IDs, observed duration, parents, release gate and removable wait |
| trace.dependencies | A hard dependency backed by its own dependency.verified event |
| trace.artifact | Produced-by event, recipient, version, raw content and digest, JSON equality checker and its descriptor digest |

Both traces must reconstruct every observed start, end and join within the declared precision before intervention is evaluated. A supplied gate needs a policy.release event. A removable wait needs the corresponding attributed boundaries. Artifact verification recomputes its bytes and checker digest and compares parsed JSON with the checker expectation. A cached passed field is ignored. The artifact must be tied to the target endpoint and correct recipient/version. Candidate identity, work, dependency, arrival gate or output changes produce `DIVERGED`. Unidentifiable joins or missing evidence produce `INCONCLUSIVE`. Invalid event shapes and tampered bytes produce `INVALID`.

For historical input, the caller must supply `source.events` from the independently verified imported dataset. Its canonical digest must equal `origin.datasetDigest`. Every selected baseline event must exactly match the source. The caller remains responsible for the manifest and dataset verification. Calling `replay` with only a claimed historical origin is insufficient. A successful replay is still a controlled observation with zero natural samples. It supplies a fixed-trace potential effect, without predicting future model decisions.

The current independent checker intentionally supports a numeric JSON fixture. Historical coding products and complete source checkers require their own independently bound verification result from the dataset pipeline. An unsupported or missing artifact cannot be promoted to a successful historical replay. The module does not execute private task products.

Run the deterministic checks from the repository root.

```sh
node --test benchmarks/workload/causal.test.ts test/workload-budget.test.ts
```

| Design choice | Alternative considered | Reason |
| --- | --- | --- |
| Validate all nodes using topological order | Follow only the selected endpoint | A hidden cycle or duplicated identity must invalidate the supplied graph. |
| Require the original joins to match before intervention | Subtract each observed wait from the endpoint | Overlapping branches and rule gates can absorb the entire local saving. |
| Keep five narrow attribution pairs | Attribute every timestamp gap | Missing enqueue or service boundaries cannot identify the responsible layer. |
| Compare fixed artifacts, workload and structural identities | Accept a caller's passed flag | A faster run with a different recipient, version or workload does not preserve the result. |
| Require historical source-event binding | Trust the selection's origin string | A synthetic selection or rewritten event must not enter natural statistics. |
