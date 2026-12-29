# Controlled observation checks

These scripts use an explicitly supplied installed archive and four local Node
protocol clients. They load public SDK exports and shipped reference Programs.
They read no model profile and invoke no model. Output is controlled evidence.

The collector adds a bounded in-memory structural stream around the native
process bridge. Default SDK recording, task rules, receipt checks and client
requests stay enabled in both arms. It excludes prompts, arguments and replies.
Each retained row has a source-local sequence and a monotonic timestamp. The
final flush records its digest, byte count and explicit overflow interval.

Teams exercises three dependency-linked tasks, a private reader-to-writer
message and the writer's use of that message. ScaleMAS exercises publication,
three peer searches and visits, and three downstream citations. Fixed causal
barriers make the fixture reproducible. These are controlled client behaviors,
not reconstructed historical arrival times. They cannot estimate natural load.

Run only after registering the actual code and archive for formal measurement.
Use a fresh output directory. The command defaults to five pairs for each of T
and S in cold and steady processes. Round order alternates observer off/on.
Steady samples perform a separate complete warmup in the same worker process.
The process creates fresh Hosts and native children for the measured sample.

```sh
node benchmarks/workload/observer/run.mjs \
  --archive "$ARCHIVE" --sha256 "$SHA256" --out "$NEW_OUTPUT"
```

`comparison.json` requires the exact same call sequence, output witness,
default fact-kind counts, final status and resource cleanup in each pair.
Every failure preserves its evidence. It reports the proposed 5% observation
budget without applying an absolute timing requirement in CI. Parent-process
CPU, RSS and event-loop delay are recorded. Child CPU and RSS remain unmeasured.
Exports are measured separately from work. OS caches are not flushed.

For a single deterministic diagnostic against an already installed archive,
pass its package directory explicitly. Fault checks do not enter the paired
cost distributions.

```sh
node benchmarks/workload/observer/worker.mjs \
  --package "$PACKAGE_ROOT" --program T --observer on --phase cold \
  --out "$DIAGNOSTIC" --fault lost-reply
node benchmarks/workload/observer/worker.mjs \
  --package "$PACKAGE_ROOT" --program S --observer on --phase cold \
  --out "$DIAGNOSTIC" --fault stop-failure
node benchmarks/workload/observer/worker.mjs \
  --package "$PACKAGE_ROOT" --program S --observer on --phase cold \
  --out "$DIAGNOSTIC" --capacity 2
```

The lost-reply case withholds a reply after the endpoint ran. It does not issue
another action after cancellation. Task verification stays INCONCLUSIVE. The
stop-failure case deliberately withholds a stop receipt and requires pending
resources even after actual fixture children have exited. A capacity of two
keeps the business outcome but reports COVERAGE_GAP for the collector. These
are C08/C09 controls. They provide no model-quality or production frequency
claim, and only cover the stated local lifecycle paths.
