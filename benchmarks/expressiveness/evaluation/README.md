# Independent Expressiveness task checks

These commands evaluate the frozen source delivered by a Run. They never execute
candidate code on the host. They use the recorded ProgramBench evaluator and
local test/image inputs, independently of the Agent clients and the Host record.
The user must supply the evaluator checkout and its dependencies. No new model
request or generator participates.

Use a clean ProgramBench checkout at
`895f65916bc5ba34a915d36da321fde0301125ad`. Its Python environment needs that
checkout's declared evaluation dependencies. The test dataset is
`programbench/ProgramBench-Tests` at
`5954a1957b5e0d770ec2c5523506abd212806315`. The commands enforce offline cache
access and reject missing branch archives or different image identities.

```sh
# Run with the evaluator environment's Python executable.
/path/to/ProgramBench/.venv/bin/python benchmarks/expressiveness/evaluation/run.py preflight \
  --upstream /path/to/ProgramBench --output /private/new-preflight-directory

/path/to/ProgramBench/.venv/bin/python benchmarks/expressiveness/evaluation/run.py evaluate \
  --upstream /path/to/ProgramBench --task pastel \
  --source /private/stopped-run-source --output /private/new-evaluation-directory
```

Supported tasks are `pastel`, `fd` and `pandoc`. Every output directory must be
new. It contains raw evidence and can include source, checker output and local
paths. Keep it in ignored experiment storage. The source freezer excludes Git,
Python caches and an old root executable. It rejects links, nonregular files,
known reference hashes, missing compile.sh and inputs exceeding 8 MiB or 4,096
files. Its deterministic tarball and per-file inventory anchor the evaluated
bytes. Reports also identify every independent checker script by SHA-256.

Tar members have a fixed ZIP-compatible timestamp of 2000-01-01 UTC. The gzip
header uses zero. Earlier tar files used 1970, which can break zipapp builds.
Keep the archived evaluator matched to its receipts. A different freezer
requires a separate evaluation ID and a file-by-file input comparison.

The preflight independently checks the reviewed test denominators, every active
branch archive, task metadata and Docker image id, then runs all nine business
checks against the execute-only references. It does not assert that a candidate
was successful or that a model experiment ran.

Evaluation first compiles the source inside an owned offline container. It stops
all build writers, commits that stopped filesystem and starts a fresh read-only
check container for each invocation. Native compilers and runtimes come from the
recorded task image. A trusted Python harness runs with isolated imports from
outside the candidate directory, limits stdout/stderr to 64 KiB each and bounds
one invocation to five seconds. Its small fixture tree is separate from the
candidate source. The three business checks are fixed independently.

| Task | Three business checks | Full scored denominator |
| --- | --- | --- |
| Pastel | red to hex, hexadecimal to RGB, invalid color rejection | 1,114 |
| fd | filename filtering, depth restriction, invalid regex rejection | 1,235 |
| Pandoc | heading, nested emphasis, link conversion | 5,214 |

fd's equivalent leading `./` spelling is removed and its output lines are sorted.
Other successful output is compared byte for byte. Invalid-input cases require
a nonzero exit, nonempty diagnostic and empty stdout. Timeouts and truncated
output fail. `--business-only` runs these small checks without the full suite.

The full check uses the unmodified evaluator in a separate Python process.
Four branches can run concurrently, each limited to two CPU cores. The child
evaluator is bounded to two hours. Upstream per-branch timeouts and retry logic
remain unchanged. Pandoc uses four pytest processes per parallel branch so
one-second retry delays can overlap. Pastel and fd use two. A serial crash
retry keeps one process. These are scheduling limits within the same quota.

The deployment wrapper gives every test branch an empty `/workspace/eval/tests`
mount before ProgramBench unpacks the branch. Launchers with no explicit test
path discover only that directory. Explicit paths still apply. The wrapper
isolates pytest configuration and excludes parent conftests above `eval/`.
Pytest keeps the launcher's working directory as its root, preserving the
JUnit names of scripts that change into `eval/` first.
The submitted archive, compilation and frozen test list are unchanged. No
candidate filenames are special-cased and the audit still rejects extra tests.
The XML output remains in `eval/` for the upstream Docker copy.

The wrapper supplies network isolation, 4 GiB memory, 512 processes,
no privilege escalation, exact local images and ownership labels. The evaluator
still owns compilation and its test logic, including its original root compilation
identity. This official compatibility score does not establish resistance to a
malicious candidate attacking the upstream checker. The independent business
checks use UID 1000, no capabilities and stopped build snapshots. Its Docker arguments and private
output remain available for inspection. The launcher audits cleanup and removes
only the exact temporary containers, tags and compiled image refs it created.
Container and image absence are both checked after cleanup. A Docker inspection
error is unknown rather than proof of absence; an honestly recorded leftover
keeps the receipt consistent but prevents candidate or adoption verification.
The independently compiled business executable and the upstream executable can
have different hashes; both are reported with their shared source archive.

The score audit uses all active expected names, removes only the frozen ignored
names, counts duplicates, missing, unexpected and not-run cases, and preserves
the full denominator. A skipped case contributes no pass. Infrastructure errors
remain separate from business failures. A partial candidate score can have a
complete, valid evaluation. `report.json` additionally requires all three business
checks for its candidate-level `verified` result.

```sh
python3 benchmarks/expressiveness/evaluation/run.py verify \
  --upstream /path/to/ProgramBench --task pastel \
  --result /private/evaluation/evaluation-raw.json \
  --receipt /private/evaluation/report.json
```

`verify` rechecks result identities and counts without running the candidate.
With a receipt it also checks the original raw-result hash. This is a score and
provenance audit. It does not replace Host lifecycle verification, a cross-member
adoption trace or a new independent build. Keep the trusted original receipt
alongside its immutable experiment registration.

## Recheck an original candidate receipt

New evaluations write format 2 receipts. They retain raw business and cleanup
observations, the source inventory, full official results when available, checker
source snapshots and `receipt-integrity.json` with the original file hashes.
Register the integrity file's own SHA-256 in the trusted outer experiment
manifest. An attacker replacing every original file and its anchor cannot be
detected without that independent trusted digest.

```sh
/path/to/ProgramBench/.venv/bin/python benchmarks/expressiveness/evaluation/run.py recheck \
  --upstream /path/to/ProgramBench --task pastel \
  --source /private/stopped-run-source --output /private/existing-evaluation-directory
```

This command executes no candidate, model, compiler or Docker command. It reads
the exact offline task/test metadata, rebuilds the deterministic source archive,
recomputes all business decisions and the complete official score roster,
cross-checks official executable/error metadata and evaluator deployment, checks
the effective Docker launches in `owned-docker.jsonl` against the collection
and resource policy and reconciles cleanup evidence. The `official.pytestWorkers`
list in `report.json` records each test container request, including retries.
The recheck also checks all original hashes, the exact
checker version and its recorded snapshots. The JSON result includes `built`,
`businessPassed`, `businessCount`, `official: {verified, passed, total}`,
`executionFailure`, `consistent`, `verified` and failure codes.

Exit 0 means the receipt is internally consistent. A failed build, failed
business checks or honestly recorded incomplete official execution can therefore
exit 0 while `verified` is false. Altered observations, score, cleanup, source,
identities or inconsistent decisions exit nonzero. Unavailable verification
inputs are identified separately. The command never upgrades a failed candidate
into a passing one. Old format receipts and different checker versions are
explicitly unverified (`LEGACY_OR_INCOMPLETE_RECEIPT` or
`CHECKER_VERSION_MISMATCH`); their recorded scores are retained and can still be
audited with the original `verify` command/checker revision. They do not silently
inherit the stronger receipt guarantee.

## Reassess a frozen delivery with a different checker

Keep the original experiment registration, case seal, adoption selector,
evaluation and verdict intact. Confirm their external digests with the original
installation. Register the new checker and the original source archive hash
before formal reassessment. Use the same designated final sources and the same
dependency manifest for every candidate in the case.

```sh
python="$UPSTREAM/.venv/bin/python"
checker="$suite/evaluation/run.py"
"$python" -B "$checker" evaluate --upstream "$UPSTREAM" --task "$TASK" \
  --source "$SOURCE" --output "$NEW" --harness-images "$HARNESS_IMAGES"
cmp "$ORIGINAL/submission.tar.gz" "$NEW/submission.tar.gz"
cmp "$ORIGINAL/source-inventory.json" "$NEW/source-inventory.json"
"$python" -B "$checker" recheck --upstream "$UPSTREAM" --task "$TASK" \
  --source "$SOURCE" --output "$NEW"
```

Use a fresh private directory for `NEW`. Also compare the task, image, fixture
and branch digests and record the new receipt hash independently. A fresh score
only assesses those exact bytes. A case verdict still requires the original
execution, collaboration, transfer and cleanup checks. Report the reassessment
separately with both revisions and zero new model samples.

## Check a claimed adopted behavior

The probe command independently builds an earlier and a later source snapshot,
then runs the same argument vector and input against both and the isolated
reference. No shell interprets the supplied argument vector.

```sh
python3 benchmarks/expressiveness/evaluation/run.py probe --task pastel \
  --before /private/member-before --after /private/member-after \
  --argv-json '["format","hex","red"]' --output /private/new-probe-directory
```

Its final JSON line has `kind: adoption-probe`, task, argv, input hash, bounded
reference observations, source/build hashes, before/after observations and exact
match decisions. `verified` requires a successfully built earlier snapshot that
mismatches and a successfully built later snapshot that matches. A missing or
failed earlier build is explicitly unknown and cannot satisfy that assertion.
The caller must independently connect the change to another member's published
content and the receiver's actual read. A before/after behavior change alone
cannot establish that causal link.

## Missing evaluator dependencies

The reviewed `task_cleanroom_v6` images contain pytest but lack pytest-timeout
and pytest-rerunfailures. Some frozen test launchers also install HTML/PDF
packages. An unchanged image with network disabled therefore returns missing
results or `not_run`; that baseline must remain failed, never become a zero-score
successful evaluation.

A separate, explicit checker dependency layer can supply those packages:

```sh
python3 benchmarks/expressiveness/evaluation/build-harness.py \
  --prefix anyswarm-checker --output /private/new-harness-images.json

/path/to/ProgramBench/.venv/bin/python benchmarks/expressiveness/evaluation/run.py smoke \
  --upstream /path/to/ProgramBench --harness-images /private/new-harness-images.json \
  --output /private/new-offline-smoke-directory
```

The layer build acquires pinned Python packages and Pandoc's system libraries;
no candidate or test archive enters that build. The resulting manifest records
the exact original cleanroom id, Dockerfile and hash, Python package inventory
and installed image id. Private package acquisition logs are retained beside the
manifest with their own hashes. Evaluation verifies the manifest's base label and image
identity, records the supplement and manifest hash, and keeps every candidate
build and test invocation offline. `PIP_NO_INDEX=1` lets unchanged test launchers
reuse installed packages. Test sources, expected names and scoring remain those
of the frozen upstream revision. These are evaluator-only images: never use them
as Agent task images. Pass `--harness-images` explicitly to `evaluate` or `smoke`;
omitting it retains the unmodified cleanroom behavior.

## Smoke and task Worker images

```sh
/path/to/ProgramBench/.venv/bin/python benchmarks/expressiveness/evaluation/run.py smoke \
  --upstream /path/to/ProgramBench --output /private/new-smoke-directory

node benchmarks/expressiveness/evaluation/build-layers.mjs \
  anyswarm-expressiveness:local anyswarm-expressiveness /private/new-images.json
```

Smoke creates tiny, plainly incomplete source stubs with ordinary help/version
success, errors for other actions and an unrelated failing member self-test.
It runs the complete pipeline for all three inputs and requires valid complete evaluation, successful
build/cleanup and detection of a known failing business check. Its scores belong
only to those controlled stubs and never count as model acceptance.

The layer builder copies only each task's execute-only reference executable and
the allowlisted documentation/license paths onto the selected native Worker.
It excludes original repositories, evaluator code, hidden test packs and SDK
examples. It verifies actual UID 1000, a writable temporary HOME, native runtime
and compiler availability, unreadable/unwritable reference bytes, absent private
SDK directories and the actual reference version. It records immutable Worker,
reference and resulting image identities. These images are explicit local build
outputs and are not published.
