# Expressiveness acceptance runner

Start with [the public examples](../../docs/en/expressiveness.md) or
[中文指南](../../docs/zh/expressiveness.md). The credential-free regression
is `npm run build && npm run examples:expressiveness`. It includes a
single member and seven collaboration patterns. The [verification manual](../../docs/architecture/36-expressiveness-verification.md)
explains what each observation can establish.

This separate runner is for an operator with an approved experiment budget.
Use a clean Linux checkout on x86-64 or arm64, Node.js 24, Python 3, Git,
bubblewrap, Landlock ABI 4 or newer, Docker and a compatible OpenSandbox
deployment. The executable deployment uses a matching native Codex binary
and its sibling code-mode host. Native clients are explicit dependencies
of the [Worker image](images/README.md). Supply the offline
[ProgramBench inputs](evaluation/README.md) for the three long cases.
Keep every private output under ignored `experiments/`. Keep the clean
consumer outside Git. Use an unused registration directory for a new campaign.

## Build and preflight without inference

```sh
npm ci --ignore-scripts
npm run build
npm run test:focus -- 'test/cutover/expressiveness/*.test.ts'
node --test 'benchmarks/expressiveness/**/*.test.ts'
private="$PWD/experiments/expressiveness"
mkdir -p -m 700 "$private"
archive=$(npm run --silent pack:release -- "$private" --skip-build)
consumer=$(mktemp -d)/consumer
node benchmarks/expressiveness/stage.mjs "$archive" "$consumer"
node benchmarks/expressiveness/images/build.mjs "$archive" swarm-acceptance:local
node benchmarks/expressiveness/evaluation/build-layers.mjs \
  swarm-acceptance:local swarm-acceptance "$private/tasks.json"
suite="$consumer/benchmarks/expressiveness"
cli="$suite/cli.js"
"$UPSTREAM/.venv/bin/python" -B "$suite/evaluation/run.py" preflight \
  --upstream "$UPSTREAM" --output "$private/preflight"
ANYSWARM_TEST_IMAGE=swarm-acceptance:local ANYSWARM_NATIVE_CODEX="$CODEX_BINARY" \
  ANYSWARM_PROBE_MODEL="$MODEL" ANYSWARM_SANDBOX_CONFIG="$SANDBOX_CONFIG" \
  node dist/test/cutover/expressiveness/native-roundtrip.js
```

`UPSTREAM` is the clean evaluator checkout. `CODEX_BINARY` is an absolute
native executable. `MODEL` chooses the client's model-specific tool protocol
against the deterministic local server. `SANDBOX_CONFIG` points to private
JSON with the service endpoint and API key. For the optional filesystem and TCP canaries run
`node dist/test/cutover/environments/boundaries.js all` once without and
once with `--restricted`. The [diagnostic](../../test/cutover/environments/boundaries.ts)
lists its environment variables. Only disposable files and owned listeners participate.
The P5 probe assumes a local
deployment with a reachable private bridge at `172.17.0.1`.
The native roundtrip uses real clients and disposable resources but only
scripted provider responses. It never establishes real model acceptance.

## Register once and run one case at a time

Supply a private trusted ES module at `$private/profile.mjs`. Never give a
shared provider key to an Agent. This example expects an operator-selected
Responses route and a private OpenSandbox service.

```js
export default {
  traffic: 'model',
  provider: process.env.PROVIDER, model: process.env.MODEL, effort: process.env.EFFORT,
  upstream: process.env.RESPONSES_ENDPOINT,
  headers: { authorization: 'Bearer ' + process.env.PROVIDER_TOKEN },
  image: 'swarm-acceptance:local',
  projects: {
    pastel: 'swarm-acceptance-pastel:local',
    fd: 'swarm-acceptance-fd:local',
    pandoc: 'swarm-acceptance-pandoc:local',
  },
  codex: process.env.CODEX_BINARY,
  sandbox: {
    endpoint: process.env.SANDBOX_ENDPOINT, apiKey: process.env.SANDBOX_API_KEY,
    gateway: '172.17.0.1',
  },
}
```

Use `traffic: 'controlled'` for a local scripted provider. Such checks can
satisfy protocol assertions but always contribute zero accepted model samples.
This is a trusted operator declaration. Registration and endpoint identity
are necessary to interpret provider evidence.

The deployment must specify the complete endpoint ending in `/v1/responses`.
The catalog and provider token are operator responsibilities. Confirm the
route, allowed tools, model and budget before submitting an actual request.
Use unique UTC experiment IDs and the [experiment workflow](../../docs/workflows/experiment.md).

```sh
root="$private/runs"
node "$cli" freeze --root "$root" --profile "$private/profile.mjs" --first "$FIRST_EXP_ID"
```

Register the returned pin, `registration.json` rows and evaluator inputs
before starting model work. The freeze command performs no inference.
Each `run` command below can spend money. Do not loop over cases to replace
a failure. A case directory is single-use. Review each result and confirm
cleanup before admitting the next case. Choose one row with `CASE`.

| Order | Cases | Shared work limit per case |
| --- | --- | --- |
| Initial configuration and passive Board | P0, B, P1, P2, P3, P4, P5 | 5 min |
| Legion and receipt loss | L0, L1, L2, FL | 8, 8, 60, 8 min |
| Git and lock recovery | G0, G1, FG | 15, 60, 8 min |
| Handoff and stale writers | A0, A1, FA | 12, 60, 8 min |
| Knowledge, Research and Teams | S, R1, R2, R3, T | 15, 6, 6, 6, 15 min |

```sh
node "$cli" run --root "$root" --pin "$PIN" --case "$CASE" --profile "$private/profile.mjs"
node "$cli" verify --root "$root" --pin "$PIN" --case "$CASE" --seal "$SEAL"
```

`PIN` comes from registration and `SEAL` from the one recorded case.
Retain both independently. The full plan has 22 samples, at most four
simultaneous members and 330 shared work minutes. It imposes no
campaign-wide request-count limit. A single exchange can generate up to
three metered requests for transient failures before any response is
forwarded. Every attempt retains its own receipt and consumes the existing
deadline. Deployment determines cost and quota. Unknown outcomes
may incur charges.

## Assess long deliveries and verify the whole campaign

Use the [evaluation guide](evaluation/README.md) to obtain the evaluator-only
dependency image manifest if the original cleanroom lacks test dependencies.
Report that difference. Run `evaluate` once for each long case after sealing.
It does not initiate model work.
If a checker needs correction, follow the [frozen-delivery procedure](evaluation/README.md#reassess-a-frozen-delivery-with-a-different-checker).
Preserve the first receipt, verify source identity and publish the separate
assessment with both revisions. The original campaign pin still applies.

```sh
node "$cli" evaluate --root "$root" --pin "$PIN" --case "$CASE" \
  --seal "$SEAL" --upstream "$UPSTREAM" --harness-images "$HARNESS_IMAGES"
node "$cli" verify --root "$root" --pin "$PIN" --upstream "$UPSTREAM"
```

A reviewer may record a supplemental transfer vector in
`$root/$CASE/adoption.json`. Select it only from the frozen work. For L2 use
`{ "kind":"board", "publication":"operation-id", "receiver":"agent-id" }`.
The verifier loads the actual published argv. For G1 and A1 use
`{ "kind":"git", "basis":"peer-commit", "contribution":"later-commit", "ablate":{"path":"solution/filter.py","first":12,"last":14}, "argv":[], "stdin":"" }`
with full commit IDs and an independently reproducible vector.
Use one-based inclusive line numbers in the receiving commit. The verifier
removes up to 64 surviving peer lines in an independent copy, verifies
their origin and requires the resulting executable to run successfully
with a changed answer. The verifier
compares the earlier, integrated and final behaviors inside isolated containers.
No selector means no demonstrated adoption. The official roster stays fixed.

Offline verification needs private evidence and the same trusted installation.
Some product checks require local Docker images. It never reads the model
profile. The output includes per-check expectations, actual values, verdicts
and evidence locations. Its exit status is nonzero for incomplete acceptance.
Only reviewed, redacted observations belong in GitHub.
