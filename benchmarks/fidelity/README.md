# Reference fidelity

[Issue #414](https://github.com/AnySwarm/anyswarm/issues/414) fixes the [74 checks](../../docs/designs/swarm-program/M1.5.md). See the [implementation manual](../../docs/architecture/37-reference-fidelity.md) for the policy, capture, identity and cleanup boundaries. This tooling is for a Linux source checkout with Node 24, npm, Python 3, Git and Docker. Installing the SDK alone does not install the reference projects.

## First checks

```sh
npm ci --no-audit --no-fund
npm run build
npm run fidelity -- list --check-spec docs/designs/swarm-program/M1.5.md
npm run fidelity -- doctor --offline
mkdir -p experiments/fidelity
trial=$(mktemp -d "$PWD/experiments/fidelity/quick.XXXXXXXX")
archive=$(npm run --silent pack:release -- "$trial" --skip-build)
sha256sum "$archive"
ANYSWARM_TEST_PACKAGE_ARCHIVE="$archive" \
  ANYSWARM_TEST_PACKAGE_SHA256="$(sha256sum "$archive" | cut -d' ' -f1)" \
  node scripts/fidelity-ci.ts
```

Quick CI exercises installed public exports, local Git, independent computations, resealed negative controls, rejection of stale checker metadata and a partial strict proof. The six cached upstream inputs in [upstream-cache.json](upstream-cache.json) include the upstream revision, common input digest, private observation digest and public projections. They were extracted from actual reference runs before the CI check. Regenerate the observations in fresh private directories and review their differences whenever updating the pins. There is no CI path that updates this file. Cached checks cannot certify an upstream run.

The quick installed gate includes S04 rollback and retry, the full S05 corpus and R07's actual final result. The focused cutover suite covers admission, delayed observations, cancellation, workload and evidence failures without model credentials. The native cases need the full local deployment. For A16 an optional `FIDELITY_AGENSH_PROMPTS` directory must match the independently exported pinned templates byte for byte.

## Preparing a full run

Follow the [Legion](reference/legion/README.md) and [Agensh](reference/agensh/README.md) preparation guides. Both require clean, separate pinned checkouts. Install the Board dependencies in an isolated Python environment. The router builds from the original shrinkwrap. Warm an explicit offline npm cache from a separate copy first. Prepare the neutral Git image using the Agensh dependency Dockerfile, not a previous candidate. Set `FIDELITY_CODEX` to the absolute native ELF path with its adjacent helper, `FIDELITY_SANDBOX_CONFIG` to the private OpenSandbox JSON and `FIDELITY_PI_MODULE` to the absolute path of `@earendil-works/pi-coding-agent@1.5.0/dist/index.js`. None of these files should contain upstream inference keys.

```sh
base="$PWD/experiments/fidelity"
export LEGION_REF="$base/upstream/legion"
export AGENSH_REF="$base/upstream/Agensh"
export LEGION_PYTHON="$base/l-env/bin/python"
export AGENSH_PYTHON="$base/a-env/bin/python"
export FIDELITY_NPM_CACHE="$base/a-npm-cache"
router=$(mktemp -d "$base/router.XXXXXXXX")
cp "$AGENSH_REF"/core/mini-router/package*.json "$router/"
npm ci --prefix "$router" --cache "$FIDELITY_NPM_CACHE" --ignore-scripts --no-audit --no-fund
export FIDELITY_WORKER_IMAGE="anyswarm-fidelity:$(git rev-parse --short HEAD)"
node benchmarks/expressiveness/images/build.mjs "$archive" "$FIDELITY_WORKER_IMAGE"
npm run fidelity -- doctor --offline
```

[Native client image instructions](../expressiveness/images/README.md) also describe offline reuse of the pinned FreeHand checkout. X03 needs functioning Docker and OpenSandbox, the native Codex command, Linux Landlock, bubblewrap and private disposable projects. The doctor checks locally visible prerequisites. It does not open a remote sandbox or prove that a future allocation will succeed. Prepare dependencies before relying on the offline flag. Offline runs can create private Docker networks and use a configured local OpenSandbox service. They use controlled local replies and no paid inference.

## Collect once and verify twice

Use a clean build and a new private directory. For formal runs record the source, archive, checker and input pins in the originating Issue before execution. Keep direct access to the original indexes restricted. In addition to the suite commands the runner accepts `--case G02` or `--program S` instead of `--all`. Give the same eight-digit hexadecimal seed to both collections when varying private input.

```sh
set -eu
proof=$(mktemp -d "$PWD/experiments/fidelity/proof.XXXXXXXX")
npm run fidelity -- reference --offline --all --out "$proof/ref"
npm run fidelity -- candidate --offline --all --archive "$archive" --out "$proof/candidate"
npm run fidelity -- compare --reference "$proof/ref" --candidate "$proof/candidate" --out "$proof/diff"
npm run fidelity -- mutate --proof "$proof" --out "$proof/negative"
refpin=$(sha256sum "$proof/ref/index.json" | cut -d' ' -f1)
apppin=$(sha256sum "$proof/candidate/index.json" | cut -d' ' -f1)
for output in report review; do
  npm run fidelity -- verify --offline --proof "$proof" --strict \
    --reference-pin "$refpin" --candidate-pin "$apppin" --out "$proof/$output.json"
done
cmp "$proof/report.json" "$proof/review.json"
```

A nonzero collection exit can still leave useful evidence. Inspect `gaps` and compare the completed subset. Preserve failed originals. Never replace a reported score with a later diagnostic. Keep private input, model conversations, workspaces, raw records and checker output under ignored `experiments/`. Only sanitized projections and pins belong in a PR.

### Expected legacy failure

With the same archive, run a separate comparison for the older independent Board loop. It must fail on the 60,000 ms prompt for member 2. Missing components or version mismatch are insufficient.

```sh
legacy=$(mktemp -d "$PWD/experiments/fidelity/legacy.XXXXXXXX")
node scripts/fidelity.ts reference --case L04 --offline --out "$legacy/ref"
node scripts/fidelity.ts candidate --case L04 --offline --variant legacy-l2 \
  --archive "$archive" --out "$legacy/candidate"
code=0
node scripts/fidelity.ts compare --reference "$legacy/ref" --candidate "$legacy/candidate" \
  --out "$legacy/diff" || code=$?
test "$code" = 1
```

## Where to inspect each group

| IDs | Rules and independent evidence | Author code |
|---|---|---|
| X01–04 | [Deployment and storage](cases/X.json) | [Single](../../examples/swarm-program/expressiveness/single.ts), [replaceable claims](../../examples/swarm-program/expressiveness/claims.ts) |
| B01–05 | [Board protocol](reference/B.mjs) | [Passive Board](../../examples/swarm-program/expressiveness/board.ts) |
| L01–18 | [Legion source](reference/legion/README.md) | [Team](../../examples/swarm-program/expressiveness/reference/legion/team.ts) |
| A01–16 | [Agensh source](reference/agensh/README.md) | [System](../../examples/swarm-program/expressiveness/reference/agensh/system.ts) and [deployment](candidate/agensh/README.md) |
| G01–07 | [Git](reference/compiler/README.md) | [Compiler](../../examples/swarm-program/expressiveness/reference/compiler/README.md) |
| S01–08 | [Formula](reference/scalemas/README.md) | [ScaleMAS](../../examples/swarm-program/expressiveness/reference/scalemas/README.md) |
| R01–07 | [Research](reference/research/README.md) | [Research](../../examples/swarm-program/expressiveness/reference/research/README.md) |
| T01–09 | [Teams](reference/teams/README.md) | [Teams](../../examples/swarm-program/expressiveness/reference/teams/README.md) |

### Reading the additional controls

B05 records a missing final before operator cleanup. L02 compares real pinned read, wait and Git sync behavior. Legion executor refusal is a local admission check. A05 requires actual recipient access to history in Docker. A16 runs the deployment's own retirement and replacement logic before and after cutoff. G compares frozen Git outputs independently of the controller tests. S04 distinguishes billed domain attempts from a failed transaction. S05 checks 336 replies against its original ordering and a separate numerical oracle. R03 uses asynchronous fixture I/O. Live lookup is synchronous. R07 checks what the Lead actually delivered, or explicitly expects a failed run. T05 interrupts both Controllers on either side of client emission and retains uncertain mail. The additional local failure rules are documented in the [manual](../../docs/architecture/37-reference-fidelity.md).

### Focused delivery regressions

The cutover CI job runs the public regression tests under
[test/cutover/fidelity](../../test/cutover/fidelity). The following subset
covers group staging at 32 and 33 posts, stale notice receipts, Legion
debounce and refusal, synchronous abort completion and the clock defaults.

```sh
npm run test:focus -- test/cutover/fidelity/{agensh-composition,agensh-notices,legion-notice-lifecycle,activation-outcome,live-window}.test.ts
```

The installed A05 comparison separately checks the native recipient in a
container. A local endpoint supplies the replies. The pinned Legion loop
determines ordinary wake and history behavior. Retaining an undelivered
batch after a confirmed executor refusal is an explicit local policy.

## Separate live plan

[Matched work windows](live/types.ts) are 30 minutes per model arm for
Legion and Agensh. Legion reserves five of those minutes for final turns.
Agensh closes admissions with 15 minutes remaining. The default controlled
Agensh clock spans one logical hour. It is separate from the live allowance.

`npm run fidelity -- live-plan --archive "$archive"` returns the nine proposed conditions, including both source arms. `--program L,A` selects just the paired variants. The plan makes no inference requests. Source deployment instructions are available for [Legion](reference/legion/live/README.md) and [Agensh](reference/agensh/live/README.md). Configure their environment variables above before using those guides. Their launchers do not inherit operator credentials.

Build extra task images with `node benchmarks/fidelity/images/build.mjs "$archive" "$FIDELITY_WORKER_IMAGE" anyswarm-fidelity "$trial/images.json"`. The neutral Legion source image is separate from both SDK images. The Agensh candidate adds the archived notice-aware Session command. The Pastel and Pandoc references remain execute-only. The operator must supply the task files and exported skill templates from the locked deployment.

`scripts/fidelity-live.ts` prepares one arm in a new plan file. Supply `--arm`, `--archive`, `--image`, `--provider`, `--model`, `--effort`, `--exp-id` and `--plan`. Use `--task` for the Legion input directory and `--templates` for the Agensh prompt export. The original Agensh launcher resolves its own provisioned images. Short arms optionally accept `--backend`. Profiles and environments can also be composed directly through the [SDK](../../docs/en/expressiveness.md).

Only after authorization and registration, add `--run`, `--registration` with the Issue comment URL, `--plan-sha256` and `--profile` with a private trusted operator module. Run one command at a time under a common `flock`. Every arm has its own EXP ID and fails if its output directory exists. The original source L launcher writes the separate `l-live-<EXP ID>` directory. The output pin identifies one delivery, not an evaluation verdict. The operator checks [task scores](../expressiveness/evaluation/README.md), interactions and cleanup independently. A partial or skipped live run cannot contribute an engineering pass.
