# Offline Swarm workload characterization

This checkout implements [#420](https://github.com/AnySwarm/anyswarm/issues/420) against the
[frozen #419 design](https://github.com/AnySwarm/anyswarm/tree/606a04da8396744605275d0ca3fc0a8042cd5ccb/docs/designs/swarm-program/m2.2).
`plan.json` and `cases.json` are verbatim inputs from that commit. `pins.json` carries the public
[#414 registrations](https://github.com/AnySwarm/anyswarm/issues/414#issuecomment-8141905356).
The [published results](https://github.com/AnySwarm/anyswarm/issues/414#issuecomment-8147290467) cover one observation per Program.
The analysis cannot launch a model, load a profile, or spend a previous allowance. `collect`
and non-offline tiers are blocked. D2 is NOT_RUN.

## Reproduce without credentials

Use Linux and Node 24 in the repository root. No private files or installed SDK are needed for
the empty-manifest path. Every output directory must be new. Keep it under ignored `experiments/`.

```sh
umask 077
mkdir -p experiments
D=$(mktemp -d "$PWD/experiments/workload-XXXXXXXX")
W=benchmarks/workload
printf '%s\n' '{"schema":1,"runs":[]}' > "$D/input.json"
npm run workload -- inventory --catalog "$W/plan.json" --out "$D/catalog"
npm run workload -- ingest --inventory "$D/catalog" --manifest "$D/input.json" --out "$D/import"
npm run workload -- verify --dataset "$D/import" --out "$D/checked"
npm run workload -- plan --dataset "$D/checked" --tier offline --out "$D/plan"
npm run workload -- characterize --dataset "$D/checked" --out "$D/report"
npm run workload -- replay --selection "$W/replay-selection.json" --traffic controlled --out "$D/control"
node --test --test-concurrency=1 benchmarks/workload/*.test.ts benchmarks/workload/budget/*.test.ts test/workload-*.test.ts
```

With no files the report contains seven disclosed observations, zero imported runs, blank
measurement cells, no timing charts and COVERAGE_GAP. `control` checks a synthetic join graph.
It adds zero historical samples. The SDK package contains no analysis code.

## Authorized originals

Make a local manifest with `schema: 1` and a `runs` array. For each available observation copy
the corresponding object from `catalog/inventory.json`. Set `privateRoot` to an absolute canonical
directory and `fileAllowlist` to an array of relative file names. Set `checkerRevision` to the
actual historical checker commit. Supply `expectedDigests` mapping selected names to independently
retained SHA-256 values when available. Pin the input manifest privately before analysis.
Use only trusted stationary files. No paths found inside evidence are opened. Duplicates, links,
unrecognized names, files over 128 MiB and path traversal are refused. Preserve failed prefixes.

| Arm | Additional evidence beyond admission.json, receipt.json, delivery.json and check.json |
| --- | --- |
| B, T, S, R, G | run.json, provider.jsonl, native.jsonl |
| T | contract.json, team/team-state.json, tests.json |
| G | clones.jsonl, independent.json, rebuild.json and tree/{parser,lexer,codegen,compile}.mjs |
| A | deployment-result.json, run/live-result.json, provider-receipts.jsonl and run/deadline-submission.tar.gz |
| L | provider.jsonl, native.jsonl, clock.jsonl and operations.jsonl |
| A and L scores | review/binding.json and review/assessment/{source-inventory.json,report.json,receipt-integrity.json,submission.tar.gz,evaluation-raw.json,business-records.json} |

Set `rosterRoot` for A or L to the upstream task directory containing the independently pinned
`tests.json`. To compare L's later evaluation, nest `assessment` with `expId` equal to
`EXP-20261228-17`, its own `privateRoot`, `expectedDigests` and the six assessment names above
without the `review/` prefix. It must match the earlier source inventory. No archive is unpacked
and no historical code or checker is run. Scoring re-tallies stored outcomes against the roster.
Other cohorts are excluded before aggregation. Optional #412 seals can identify an older sample
but cannot establish applicability to the current SDK.

## Read the evidence

1. `ingest` takes a private, read-only snapshot of selected evidence. `verify` checks registered
   identities, local receipts, digest pins and overlapping copies. A disagreement is a nonzero
   mismatch. Absent layers or truncated records limit coverage. A local digest or a locally
   recomputable seal alone cannot prove authenticity. Preserve an independent original.
2. `verify` and `characterize` each decode the snapshot again. Cached pass flags and derived files
   cannot upgrade a verdict. For independent reproduction start again from the original manifest
   in a fresh process and compare `streams.json` and the report. Keep **all intermediate directories
   private**, including `private.gz`, normalized streams, object rows and `handoffs.jsonl`. Review
   any proposed public aggregate separately. Never upload a working directory.
3. `inventory.json` tracks availability per run. `verified-artifacts` covers only the admitted
   trace and named structural witness. `partial` can include valid observations even on a failed
   task. `coverage.csv` gives denominators and exclusions. `per-run.csv`, `per-turn.csv` and
   `summary.json` separate observed activity, recorded usage, completeness and outcomes.
   `profiles.md` and each Program page describe limitations. Charts require actual points.
4. A request attempt belongs to an exchange, member generation and activation. Native IDs join
   through the scoped call digest. Temporal brackets start after a completed forwarded attempt
   and end at the next attempt or turn end. They show placement only. Cached input is included
   in input tokens. Zero recorded SDK frames does not imply zero shell actions. Logical reads
   may commit accounting. Dispatch-to-terminal activity includes I/O. Unknown intervals remain
   unassigned. Provider spans include service, network and routing. Wall times have millisecond
   resolution. No subtraction across uncalibrated clocks.
5. `decision.md` and `replay.json` retain COVERAGE_GAP and INCONCLUSIVE for this historical
   schema because pre-queue arrivals and critical dependencies are missing. The Agensh bound
   changes only post-declaration latency. It cannot estimate an earlier declaration or task speed.
   See [graph validation](causal.md), [controlled observation](observer/README.md) and
   [simulation-only budget accounting](budget/README.md).

### What a witness establishes

| Program | Checked | Unresolved |
| --- | --- | --- |
| Board | Original writer, different reader, matching fragments in one turn | Missing member combinations |
| Teams | Ownership, prerequisites, private delivery, alternate exposure, frozen version | Original command execution only recorded |
| ScaleMAS | Publication, search, visit, exact peer citation and accounting | Semantic influence |
| Research | Assignments, source replies, version-specific audit and final claim status | Arrival before native serialization |
| Git Compiler | Clone waves, inherited commit, accepted updates and module presence | Runtime correctness of historical code |
| Agensh | Message visibility, retirement, cutoff, closure and frozen archive | Missing receipt, actual successor cost |
| Legion | Post validity, wake prerequisites, finals and Git head | Wake latency with no eligible signal |

For installed-package retention and deadline controls run
`node benchmarks/workload/observer/boundary.mjs --package "$PACKAGE_ROOT" --out "$NEW_DIRECTORY"`
against the reviewed #418 installation. These are isolated synthetic boundary checks. They
never enter historical activity distributions. No production instrumentation or runtime is changed.
