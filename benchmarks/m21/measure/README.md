# P5 offline measurement tools

Methodology for Issue #417, approved design `8cfa53c372736c932e8a9f2be5875cc6a5c4b4f0`
§4.2 and §4.4. These scripts do not run on import and make no native, model or
network calls. Raw records and local paths belong in ignored `experiments/`.
No benchmark results are committed here.

Use Node 24 and two independently installed/unpacked package roots with their
runtime dependencies available. Public package export paths are resolved from
each package.json; no repository source fallback is used. A deterministic tree
SHA-256 over the package files (excluding node_modules) identifies loaded bytes.
Also record the original archive SHA-256 externally: a tree digest does not
identify the tar archive, dependencies or the source commit. Baseline is repaired
#415 merge `ebe71c0442a3e54bdb1c0a77c4f21ba87603f631`, archive SHA-256
`189a79a9825f7ed487801266e389ebca3b98eaac49c8a19aa420ad7baa78d1bb`.
The runner records supplied bytes; the owner must check these baseline pins.

```sh
node benchmarks/m21/measure/cost.mjs \
  --baseline /absolute/unpacked/baseline/package \
  --candidate /absolute/unpacked/candidate/package \
  --output experiments/m21/metrics/final-cost

node benchmarks/m21/measure/simplicity.mjs \
  --source "$PWD" \
  --prettier /absolute/path/to/prettier-install \
  --output experiments/m21/metrics/final-simplicity
```

Output directories must not already exist. Do not run against active agent
workspaces. The worker creates and releases only its own child directories.
`cost.mjs` accepts `--sizes 1,8,32`, `--rounds 5` (minimum five), and
`--suites workspace,observation`. Omitted scales must be reported as unmeasured.
Run this outside shared CI; absolute timings are not pass/fail thresholds.

The cost runner alternates baseline/candidate order each round. Every
configuration gets five independent subprocess samples in each phase. Cold
means fresh process/module state; steady means one whole unreported-in-summary
warmup in that same process, followed by the recorded workload. Both use fresh
Host runs and workspace directories. OS filesystem cache is not dropped, so
cold is explicitly **process cold**, not cold disk. `loadMs` includes module
loading and package hashing; workload elapsed excludes both. CPU measures the
workload and export/verification; wall workload ends before export. Git child
CPU is not included in `process.cpuUsage`. Raw stage intervals remain separate;
concurrent durations are not summed as overall latency.

Workspace configurations use 1/8/32 members, empty directory or fixed local Git
commit, two rounds reusing each member, or retiring/replacing between rounds.
The Git commit has fixed content, author/committer dates and identity. Clones
use `--no-hardlinks`. Real SDK Host lifecycle calls the matched custom provider,
trusted script executor and artifact sink. Preparation, stop, freeze, publish
and release each retain individual intervals. Publication copies the private
workspace only after execution stops; release requires publication. Each turn
writes a fixed result, read back independently from every published workspace.
Disk bytes, allocated bytes and inode counts are captured after each wave and
for retained publications, and remaining workspace entries are counted after
cleanup. Published artifacts and the seed deliberately remain as evidence;
they are not leaked live resources. The empty directory has no checkout
semantics: its difference from Git is not a removable overhead claim. This is
a matched adapter workload, not Docker/provider isolation or full Program
fidelity. Replacement identities are separate members on both SDKs; this does
not measure an additional application generation protocol.

Observation configurations always prepare 32 idle members, independently of
observer count, and run exactly 8,192 successful managed reads returning 17.
Observers are absent, one full-Run observer, or 1/8/32 idle unrelated Agent
targets. They consume the real public `watch` stream concurrently. Independent
counts/value digests, returned fact counts/kinds, watcher errors, stale-cursor
results, SDK report, archive source coverage and independent `openRecord`
verification are saved separately. Each invoke latency and yielded event's
wall-clock observation latency is retained; fact timestamps have millisecond
precision. Quantiles are emitted only with at least 1,000 underlying samples.
Summary quantiles pool samples; raw per-round arrays permit per-round analysis.
No observer is the authority for business completion.

The separate 65,537-read configuration runs once per build as a correctness check. It exceeds the live 1,024 and archive
65,536 fact capacities. A stale watcher starts at the pre-read cursor after
completion. Honest GAP/partial/inconclusive output is retained, never promoted
to complete by a successful workload or cached report. This boundary probe is
not a replacement for the N03 scheduler/delivery/step/stop invariance test:
there are no active members here. Matched independent counts are checked even
when evidence is partial. Current tooling does not suppress detailed recording
because no public recording-off switch was assumed.

Memory includes before/after process snapshots and process lifetime peak RSS
(in KiB), including warmup; export records the same alongside elapsed time and
byte size. It does not claim an exact export-only allocation peak. Timers
cannot sample synchronous serialization reliably. Observe external process RSS
if an isolated export peak or child Git CPU is required. Histograms and
subtraction controls are analysis inputs, not an automatic performance verdict.
A reproducible regression still requires diagnosis/owner disposition.

The simplicity inventory reads the original source through Git at `ebe71c04`
and the candidate checkout without changing either. Prettier 3.6.2, TypeScript
parser, singleQuote and printWidth 110 match the approved Agensh counter. Raw
physical lines, same-format nonblank/noncomment lines and compact characters
are retained per file/part with hashes. Seven rows have application groups;
shared code and all `src/` SDK code are counted once globally with the SDK delta.
The original Agensh composition split is retained where its method boundaries
still exist. Other layer classification is conservative and requires review.
The inventory includes prompt/fixture-bearing files rather than silently
excluding them; final Program-only totals need a reviewed exclusion ledger.
No declaration duplication, control state, required concept or API usage count
is inferred from token matching. `functional-audit.json` explicitly blocks
these fields pending function-by-function review, shared import users,
added-code explanation and four user-change tests. A distinct same-guarantee
handwritten implementation must supply its own reviewed counts through
`--direct /directory/containing/counts.json`. Otherwise that column is
NOT_PROVIDED. Do not equate it with the old implementation merely to fill a
three-column table. Independent consumer trials (files, configuration volume,
first success time and help points) and real usability remain separate evidence.

Small local checks may invoke `cost-worker.mjs` directly with a tiny JSON
`--config`; these are diagnostic smoke checks, not experimental samples.
`cost.mjs` itself intentionally has no reduced-round shortcut. The final
package owner runs formal measurements and registers evidence under the Issue.
Use the separate judge.mjs command below for the MCP integration. Supply the
operator-installed MCP SDK in the candidate consumer. The Python server records
identities and digest witnesses independently. The manual Program uses the
repaired Host and the same adapter. Each run uses a new directory.

```sh
node benchmarks/m21/measure/judge.mjs --baseline /absolute/unpacked/baseline/package \
  --candidate /absolute/unpacked/candidate/package --output experiments/m21/metrics/judge-final
node benchmarks/m21/measure/functional.mjs --source "$PWD" --parser /absolute/ts5-install \
  --output experiments/m21/metrics/functional
```

Use TypeScript 5.9.3 as a separate parser for the functional inventory. The
build compiler does not provide the legacy AST API. Review the functions and
counterexamples before attributing equivalent behavior to two implementations.

All measurements cap concurrent activations at four. The workspace sweep can prepare more idle members than execution slots.

Use `--handwritten /path/to/expanded/old-sdk-comparison` with simplicity.mjs
to count the direct implementation from source using the same formatter and
scope. The tool rejects changes to old SDK files. Counts alone establish no
guarantee equivalence. Preserve the behavioral checks and adaptation diff
alongside the measurements in the private experiment directory.
