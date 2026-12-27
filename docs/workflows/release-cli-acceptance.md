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
