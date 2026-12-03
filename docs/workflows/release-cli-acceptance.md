# Release CLI acceptance

Use the exact release archive in a clean Linux VM outside the repository. Record
the implementation commit, archive SHA-256, OS, Node/npm versions, backend and
observed outcomes. Keep machine-specific output and credentials out of Git.

## Build and check the archive

```sh
npm ci
npm run build
npm run typecheck
npm run docs:check
npm test
npm run pack:release -- /tmp/anyswarm-release
sha256sum /tmp/anyswarm-release/*.tgz
```

Check the archive member listing for removed terminal scripts and fixtures. Check
the package manifest and both shipped lockfiles for the removed terminal renderer.
After installing, verify that the package's installed dependency tree also omits it.

## Fresh VM and one-shot Run

Provision Node.js 22.19 or later, npm, Git, Docker and a supported Pi or Codex
installation. Follow [Quickstart](../en/quickstart.md) for host and model
configuration. Use a new user-owned prefix and an empty AnySwarm config directory.

```sh
export PATH="$HOME/anyswarm-test/bin:$PATH"
export ANYSWARM_CONFIG_DIR="$HOME/anyswarm-test-config"
npm install -g --prefix "$HOME/anyswarm-test" /path/to/candidate.tgz
anyswarm --version
anyswarm
anyswarm setup
anyswarm doctor --smoke

mkdir "$HOME/sample-project"
cd "$HOME/sample-project"
printf '# AnySwarm release smoke\n' > README.md
anyswarm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
anyswarm trace --root ./runs --port 8787 --open
```

Check that bare invocation prints three Quickstart commands and exits 0 without
project side effects. Setup and smoke must confirm actual Sandbox lifecycle,
Worker, Bridge, file export and deletion. The built-in Run must use a configured
model, report the expected heading in its saved result, and confirm cleanup. Check
the terminal for readable milestones, the final README heading exactly once,
artifact and report paths, and the Trace
command. Open the Viewer and inspect the actual Run, Agent and exported artifacts.
Verify that the Run's Sandbox is gone after completion. Replay separately if the
VM has no browser, using a loopback SSH port forward to the Viewer.

## Eject, edit and rerun

In an empty directory outside the input project, export the example, install its
local SDK and run the emitted TypeScript source.

```sh
anyswarm eject example --dir "$HOME/editable-harness"
cd "$HOME/editable-harness"
npm install
npm exec -- anyswarm run ./harness.ts --prompt 'Verify the exported Harness' --output-dir ./runs
```

Verify the SDK archive SHA-256 against `anyswarm-source.json` and check the final
report for completed work and cleanup. Change the greeting in `business.ts` and
rerun. The final report must contain the edited greeting. The local start command
and archive pin must work after the global CLI is upgraded.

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

## Upgrade in place

Use a separate prefix and configuration directory. Install the previous release,
run setup, and save a byte-for-byte copy of the connection settings. Record the
version and the digest of `opensandbox.json`. Run `anyswarm update` and verify it
prints the npm command for that prefix and leaves both the version and settings
intact. Reinstall the newer archive into the same prefix. For a published upgrade,
run the printed command to install `@anyswarm/core@latest`.

Verify the new package version and compare the OpenSandbox configuration
byte-for-byte before running setup again. Run `anyswarm doctor --smoke` against the
existing connection and verify Worker export and deletion. A package version may
require the Worker to be rebuilt. If it does, record the first smoke result and
follow the CLI's remedy after verifying configuration preservation. Shut down the
Viewer and remove the disposable VM when verification is complete.
