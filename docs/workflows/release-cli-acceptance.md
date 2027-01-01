# Release CLI acceptance

Run these checks against one reviewed archive. Record the source SHA, working-tree
state, archive SHA-256, package version or channel, Node/npm versions, OS and
architecture. A development archive can have the same version as a stable
package with different bytes. Include failed and unverified paths in the report.

## 1. Build and freeze a candidate

Run from the repository root on Linux with Node 24, Python 3 and Git. Use a
new temporary directory for each run so artifacts cannot be overwritten.

```sh
set -eu
npm ci --ignore-scripts
npm run typecheck
npm run docs:check
candidate_dir=$(mktemp -d)
archive=$(npm run --silent pack:release -- "$candidate_dir")
sha256sum "$archive"
export ANYSWARM_TEST_PACKAGE_ARCHIVE="$archive"
export ANYSWARM_TEST_PACKAGE_SHA256="$(sha256sum "$archive" | cut -d ' ' -f 1)"
npm run test:focus -- test/npm-release-verification.test.ts 'test/cutover/*.test.ts'
```

The registry test serves the candidate by name in a controlled environment.
It verifies the download and both installation modes and checks that corrupted
bytes, wrong tags, old exports, retained old implementation files and a wrong
CLI version fail validation. See [CI reproduction](development.md#repository-ci-checks)
for the complete set of Program contract gates.

## 2. Install the package outside the checkout

Continue in the same shell. The CLI binary and the Program's SDK must both come
from the archive. Run an editable source copy in the consumer directory. Node
does not strip TypeScript inside `node_modules`.

```sh
consumer="$candidate_dir/consumer"
prefix="$candidate_dir/global"
npm install --prefix "$consumer" --offline --ignore-scripts --omit=dev --no-audit --no-fund "$archive"
npm install -g --prefix "$prefix" --offline --ignore-scripts --no-audit --no-fund "$archive"
node .github/verify-installed-program.mjs "$consumer"
cp "$consumer/node_modules/@anyswarm/core/examples/swarm-program/cli.ts" "$consumer/program.mts"
node_modules/.bin/tsc --ignoreConfig --strict --noEmit --module NodeNext --target ES2023 "$consumer/program.mts"
(
  cd "$consumer"
  cli=./node_modules/.bin/anyswarm
  test "$("$cli" --version)" = "$("$prefix/bin/anyswarm" --version)"
  "$cli" run ./program.mts --input '"sample"' --record run.json
  "$prefix/bin/anyswarm" inspect run.json
  "$prefix/bin/anyswarm" verify run.json
)
```

Verify that `report.runId` matches `run.id` and the inspected report, the
business outcome is `completed`, execution is `stopped`, resources are
`released` and verification is `consistent`. An existing record destination
must fail without overwriting the earlier evidence. Inspect and verify use only
the exported record. They should still work after the Program module is removed.

## 3. Check the changed execution and upgrade paths

- For changes affecting supervised Linux commands, use `npm run test:m2a`.
  Inspect child exit and lease release independently. A stopped CLI alone does
  not prove that a worker stopped.
- For changes affecting crash recovery use `npm run test:m2b`. Check the
  original Run identity, outstanding operations and old writer state. Never
  substitute a new run for a missing recovery receipt.
- Before replacing a pre-cutover installation, close outstanding runs and
  reconcile resource cleanup with the matching old binary. Preserve that binary
  and its private records for unresolved cases. The new CLI accepts Program
  modules and Program records only. Test upgrades in a disposable prefix and
  pin each project's local SDK with its own lockfile.
- Verify external executors and paid model behavior only with an approved
  deployment and budget. Local deterministic responses do not establish live
  model acceptance.

## 4. Check the public npm distribution

After authorized publication, use the recorded channel, exact version and
archive path. The verifier downloads the actual registry tarball, compares bytes
and installs the package by name in fresh project and global prefixes. It checks
the CLI version and exercises the installed Program SDK and record reader.

```sh
ARCHIVE="$archive" VERSION="$version" DIST_TAG="$channel" node .github/verify-npm-release.mjs
```

A delayed registry response is a reason to retry the same verification.
Keep published bytes intact and follow the
[release recovery rules](release-and-docs-versioning.md#failure-and-retry-rules).

## 5. Live control gates for 0.8.0

Keep a separate result for each [#426 requirement](https://github.com/AnySwarm/anyswarm/issues/426).
Use [#427](https://github.com/AnySwarm/anyswarm/pull/427) and the
[macOS extension in #428](https://github.com/AnySwarm/anyswarm/pull/428)
for prior evidence only. Record the approved revision, archive digest, image
identity, OS and client versions, elapsed time, sanitized inventories, observed
results and missing coverage. A change to the candidate requires fresh evidence.

| Gate | Test and passing evidence |
| --- | --- |
| R01 | Verify both installed prefixes and MCP discovery of nine actions. Separately record actual plugin discovery, versions and invocation of each tool. Without permission to enable Skills, leave that part open. |
| R02 | Launch by CLI, reconnect from a subdirectory via MCP and reverse the direction. Compare Run, members, project and deadline. Check sibling and ambiguous worktrees. |
| R03 | Race retries across clients, drop acknowledgements, change arguments and close during startup. Require one preparation, stable receipts and conflicts on changes. Replay an old request after takeover. Race identical starts on fresh SQLite state, test the five-second lock limit and retry distinct close IDs through startup. |
| R04 | Exercise starting, idle, busy, refusing and newly joined peers. Check broadcast retries, per-peer revisions and stale interrupts. Verify confirmed cancellation, unconfirmed stop and late callback classification. Require separate native evidence for steering an active model turn. |
| R05 | Withdraw queued work with an unresponsive writer. Check dispatch stops and replacements stay blocked until writer exit is proven. |
| R06 | On the final frozen archive only, measure two real hours, idle without repeated work, a useful later activation, reconnect, no-progress pause, expiry, released resources and preserved edits. Verify actual parent and MCP exits independently. |
| R07 | Exercise dirty and untracked files, user edits, zero members and rejoin on local and real Linux Docker deployments. Check shared project identity, private state and cleanup. |
| R08 | Lose the Owner or endpoint, fail recording and force a watch gap. Inspect independent writer inventory, pending cleanup and reconciliation. Require read-only unreachable state with no replay. |
| R09 | Check login failure, incompatible clients, recursive invocation, redaction and actual sandbox grants. On Linux check ChatGPT and configured Gateway separately. Reject mismatched thread providers and invalid scoped accounts, binaries or loopback routes before dispatch. On macOS test the signed standalone binary, explicit writes, exact comparison, 65,536 vs 65,537 UTF-8 bytes, denied shell, supervision and missing exit proof. |
| R10 | Require separately authorized signed-in engineering work with actual provider and model, post-disconnect input, redirection, reconnect and independently verified files and tests. Record unresolved work and unknown usage explicitly. |
| R11 | Drain a disposable npm 0.7.0 Run with its old binary. Preserve its private state and user edits. Check both migration guides, SDK, CLI and offline records from the same archive. Run the installed AutoResearch example, verify the Record and require a deleted or substituted call to fail. Record plugin removal and reinstallation separately if authorized. |

For direct CLI and MCP coverage on Linux without loading a Skill, continue from
sections 1 and 2 in a disposable environment. The test runners below come from
the checkout. Their CLI, scripted transport and runtime resolve to the installed
package. This covers scripted control paths only.

```bash
npm run test:swarm-control
probe=$(mktemp -d)
sdk="$consumer/node_modules/@anyswarm/core/dist"
mkdir -p "$probe/test/cutover/swarm-control"
ln -s "$sdk/scripts" "$probe/scripts"
ln -s "$sdk/src" "$probe/src"
cp dist/test/cutover/swarm-control/{client.test,faults.test,fixture,script}.js "$probe/test/cutover/swarm-control"
(cd "$probe" && node --test --test-concurrency=1 test/cutover/swarm-control/*.test.js)
```

Check the installed AutoResearch example in a fresh output directory. Preserve the original evidence.

```bash
ar=$(mktemp -d)
root="$consumer/node_modules/@anyswarm/core"
verify="$root/examples/swarm-program/autoresearch-migration/offline-verify.mjs"
node "$root/dist/examples/swarm-program/autoresearch-migration/index.js" "$ar"
node "$verify" "$ar/evidence.json" "$ar/record.json"
node -e 'const e = require(process.argv[1]); e.calls.pop(); console.log(JSON.stringify(e))' "$ar/evidence.json" > "$ar/invalid.json"
if node "$verify" "$ar/invalid.json" "$ar/record.json"; then exit 1; fi
```

Run the remaining deterministic gates with the same archive variables. Run
Docker checks only on the approved host with the reviewed image and resources.

```bash
npm test
for suite in program m2a m2b m3 m4 m21 cutover workspace; do
  npm run "test:$suite"
done
npm run examples:expressiveness
npm run docs:check
git diff --check
export ENVIRONMENT_PROBE_IMAGE="${IMAGE:?set the reviewed image}"
npm run test:workspace:docker
npm run eval:workspace:regression -- "$(mktemp -d)"
npm run eval:workspace -- --members 1,4,16
```

For the final R06 run, use the installed script directly. The checkout's
`test:swarm-long` resolves its own sibling CLI. The scripted harness starts
without a Codex parent or connected MCP client. Retain separate parent-exit
observations for the full journey. Keep raw evidence private.

```bash
printf '%s  %s\n' "$ANYSWARM_TEST_PACKAGE_SHA256" "$ANYSWARM_TEST_PACKAGE_ARCHIVE" | sha256sum -c -
ANYSWARM_SOAK_MS=7200000 ANYSWARM_SOAK_EVIDENCE="$(mktemp -d)" \
  node "$consumer/node_modules/@anyswarm/core/dist/scripts/swarm-long.js"
```

Core CI, Website CI and a separately authorized verification-only Release run
remain independent gates. See [release controls](release-and-docs-versioning.md)
before any remote operation.
