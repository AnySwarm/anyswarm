# Release CLI acceptance

Verify the exact package that users will receive. Record source commit, package
version/channel, archive SHA-256, Node/npm versions, OS/architecture, backend and
observed results. The [Release workflow](../../.github/workflows/release.yml)
provides automated candidate checks; this guide adds reproducible local and
manual acceptance for affected user paths.

A small documentation PR does not need every check here. Run the relevant
focused checks during development and use required CI for the merge gate.
A release candidate needs the package and native checks selected by the release
workflow, plus manual host checks when the change affects those hosts. Keep
unverified platforms and skipped checks explicit.

## 1. Build and freeze a candidate

Use a clean checkout and Node.js 24, matching CI. Pack once, then keep that archive
for installation and acceptance. The commands below use Linux checksum tools.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run docs:check
candidate_dir=$(mktemp -d)
candidate_archive=$(npm run --silent pack:release -- "$candidate_dir")
candidate_sha=$(sha256sum "$candidate_archive" | cut -d ' ' -f 1)
```

Inspect the archive manifest, production lockfile, included examples and CLI
entry points relevant to the change. Use the
[full cold-cache sequence](development.md#repository-ci-checks)
when reproducing CI package tests. The frozen install/eject checks can then run
against this exact archive:

```sh
ANYSWARM_TEST_PACKAGE_ARCHIVE="$candidate_archive" \
ANYSWARM_TEST_PACKAGE_SHA256="$candidate_sha" \
npm run test:focus -- test/anyswarm-candidate-install.test.ts
```

The checks must execute rather than skip. They install the CLI outside the
checkout, run an exported TypeScript Harness, modify its source, and check that
its local SDK stays bound to the archive. Record the source commit as well as
the displayed version: an ordinary candidate can share a stable version number.
CI artifacts include the same identity information and their run result.

## 2. Native setup and one-shot Run

Use a clean Linux VM outside the repository with Docker and a supported Pi or
Codex installation. macOS support requires its own real-host acceptance; a Linux
CI pass does not establish it. Follow [Quickstart](../en/quickstart.md) for host
configuration. Use a fresh user-owned prefix and AnySwarm configuration directory.

```sh
export PATH="$HOME/anyswarm-test/bin:$PATH"
export ANYSWARM_CONFIG_DIR="$HOME/anyswarm-test-config"
npm install -g --prefix "$HOME/anyswarm-test" /path/to/candidate.tgz
anyswarm --version
anyswarm
anyswarm setup
anyswarm doctor --smoke
```

For the current CLI candidate, bare invocation must print the Quickstart and
exit 0 without creating project state. Setup and the controlled smoke must
verify Sandbox lifecycle, Worker, Bridge, file export and deletion. The automated
Release workflow also runs the installed Quickstart and first SDK Harness with
a local controlled model; it does not need a paid model account.

For a manual model-backed Run, use an already authorized provider configuration
and budget, then create a fresh project:

```sh
mkdir "$HOME/sample-project"
cd "$HOME/sample-project"
printf '# AnySwarm release smoke\n' > README.md
anyswarm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
anyswarm trace --root ./runs --port 8787 --open
```

The saved result must contain the expected heading and a successful cleanup
receipt. Check terminal milestones, the final heading exactly once, artifact/report paths and the Trace command.
Inspect the same Run, Agent and exported artifacts in the Viewer, and verify
that its Sandbox is gone. Use a loopback SSH port forward when the VM has no
browser. Keep raw prompts and Run output private.

## 3. Eject, edit and rerun

Export into an empty directory outside the input project, install its local SDK,
and run the emitted TypeScript source.

```sh
anyswarm eject example --dir "$HOME/editable-harness"
cd "$HOME/editable-harness"
npm install
npm exec -- anyswarm run ./harness.ts --prompt 'Verify the exported Harness' --output-dir ./runs
```

Verify the SDK archive digest against `anyswarm-source.json`. Check the report
for completed work and cleanup. Change the greeting in `business.ts` and rerun;
the report must contain the edited greeting. Upgrade the global CLI separately
and verify that this exported project's local start command still uses its
original archive dependency.

The authoring example completes without creating a Runtime. Open its actual
report directory with the project's installed `anyswarm trace` and verify its
greeting, outcome and cleanup in Files & results. The Viewer must not invent a
Runtime timeline or Agent metrics for this report. Start the Viewer against a
fresh default state root before a Run exists; after a Run is saved, its row must
appear automatically while the page is visible. Check a report deep link again
after a matching Runtime arrives, and retain the original URL until the user
chooses the Runtime link.

The installed first-Harness gate in `test/first-harness-installed.test.ts` also
copies the candidate's four original TypeScript files into a directory without
compiled neighbours. Its `source-rpc` route must reach the real Pi Worker,
answer the channel question and verify the exported bytes through CLI RPC. The
release workflow enables this route using
`ANYSWARM_FIRST_HARNESS_CANDIDATE_DIRECTORY`; an ordinary Core test run without
that installed environment skips it and does not establish real-Worker acceptance.

## 4. Upgrade an existing installation

Use a separate disposable npm prefix and configuration directory. Install the
previous stable version and run setup with it. Record the version and preserve
a byte-for-byte copy of its `opensandbox.json` connection settings.

Install the candidate archive with npm into that same prefix. Verify the new
version and compare the connection settings before running setup again. With
the candidate CLI, run `anyswarm update`: it should print the npm update command
for the installation scope without silently changing the installed package or
configuration. Do not assume an older release implements this newer behavior.

Run `anyswarm doctor --smoke` against the existing connection and verify Worker
export and deletion. If the package requires a Worker rebuild, record the first
result and follow the reported remedy. For a public stable upgrade, use the
printed npm command targeting `@anyswarm/core@latest`; for an opted-in preview,
select `@anyswarm/core@next` explicitly. Preserve the chosen prefix.

Stop the Viewer and remove disposable resources after recording acceptance.
A failed install or upgrade must leave enough evidence to distinguish package,
configuration, Worker and network failures.

## 5. Check the actual public npm distribution

The workflow's post-publication verification downloads the exact registry tarball,
compares it with the accepted archive, and installs the exact version by name
in a clean consumer and isolated global prefix. It checks the SDK root import
and CLI version. Metadata availability is not an installed-user result.

For an already published candidate, repeat only verification with the actual
recorded values:

```sh
ARCHIVE=/absolute/path/to/verified.tgz VERSION=0.6.0-next.47107907008.g070b025305af DIST_TAG=next node .github/verify-npm-release.mjs
```

Next publication must leave `latest` unchanged. Stable publication must match
the intended supported release. Resume a delayed public-registry check with the
same version and archive; do not overwrite published bytes or increment the
version solely for propagation delay. See
[release recovery](release-and-docs-versioning.md#failure-and-retry-rules).
