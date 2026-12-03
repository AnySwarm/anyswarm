# Development workflow — Matt engineering skills adapter

> Project-specific workflow · Updated: 2026-11-26

The default engineering procedure is defined by the [installed Matt Pocock engineering skills](https://github.com/mattpocock/skills/tree/main/skills/engineering). This file adds only anyswarm-specific context and verification boundaries. [AGENTS.md](../../AGENTS.md) defines human/Agent autonomy and permissions.

## Current baseline and intended changes

Read the [architecture manual](../architecture/INDEX.md), [Runtime](../en/runtime.md), [SDK & API Reference](../en/reference/api.md) and [GLOSSARY](../../GLOSSARY.md) for the current implementation. The [Core / Harness design](../designs/core-harness/README.md), human-approved Issues and the owner's later explicit decisions define intended changes and acceptance. Include any authorized design update with its implementation in the same PR. Read the relevant Issue's full discussion and linked design before implementing it.

Keep approvals, dependencies, progress and evidence on the Issue/PR. A large change may use a reviewed design in `docs/designs/`, with its exact revision linked from the Issue. Mark future behavior explicitly. Once implemented, reconcile the behavior into Architecture and retire superseded requirements through Git history.

Use `/to-spec` and optional `/to-tickets` when those installed skills fit the requested workflow. Use one Issue per complete implementation PR unless the owner requests a different split. The [dynamic Lead-Worker design](../designs/dynamic-lead-worker.md) records its reviewed acceptance, while [the implementation chapter](../architecture/20-lead-worker-harness.md) describes the existing fixed and dynamic modes and remaining validation limits.

## Implementation and review

Use Node.js 22.19 or newer and install the locked development dependencies with
`npm ci`. Run `npm run typecheck` for the strict source and tooling check and
`npm run build` to refresh the JavaScript and declarations under `dist/`.
`npm test` and `npm run docs:check` build before running. Local host commands run
the compiled entry points under `dist/scripts/`. See
[TypeScript build and installation](../architecture/07-run-configuration.md#typescript-build-and-installation).

- Use `/implement` for one Issue/ticket or `/implement-spec` for a ticket graph. Follow their branch, worktree, integration and review conventions.
- Use `/tdd` at pre-agreed public seams; for tricky defects use `/diagnosing-bugs`. Repeat tests, fixes and authorized diagnostic probes within Issue scope **without reporting after each iteration**.
- Use the focused test command during local iteration and run `git diff --check`. For merge candidates, verify the full Core CI result when selected. Use local `npm test` when the Issue requires it, when reproducing a suite-wide failure, or when full CI cannot supply the required result. Run `/code-review` with separate **Spec** and **Standards** findings. Use `/pr` for a concise Summary, before/after Evidence and Merge Danger.
- If a skill is unavailable, report that limitation and follow the applicable documented engineering requirements without claiming the skill ran.

## Focused local tests

After installing development dependencies, pass one or more source test files
or quoted globs under `test/`. Select the changed behavior and its affected
callers. Group related files in a single invocation so they share one build.

```sh
npm run test:focus -- test/core-input-ledger.test.ts test/core-pi-input.test.ts
npm run test:focus -- 'test/core-thinking-*.test.ts'
```

The command rejects missing or unmatched selections and matches outside
`test/` before building. It then runs the selected compiled files serially.
Run `npm run docs:check` separately when verifying documentation. `npm test` is
the full local suite, including the documentation pretest.

## Repository CI checks

[CI](../../.github/workflows/ci.yml) runs on PRs targeting `main` and pushes to
`main`. It uses Linux and Node.js 24. A newer push to a PR cancels the previous
run for that PR. GitHub requires `Core CI`, `Website CI`, and a PR for updates to `main`. The
[merge ruleset](https://github.com/AnySwarm/anyswarm/rules/28373790) allows only
`LuNa-shi` to merge into `main`. The
[CI ruleset](https://github.com/AnySwarm/anyswarm/rules/28146126) applies to the
owner as well. Collaborators with write access can push feature branches and open PRs.

The workflow checks PR whitespace and compares both sides of the change. From a
checkout at the revision under test, run `bash .github/ci-scope.sh <base-commit>`
to see the jobs it selects. An unavailable base or an unknown path selects full
coverage.

| Changed inputs | Checks |
| --- | --- |
| README, internal Markdown or architecture inventory | Generated references and repository links |
| Website, bilingual guides or documentation images | Generated references, repository links and website build |
| Website installer, install command or either Quickstart | Website build, focused installer tests and documentation checks |
| Core, tests, workflow or other inputs | Typecheck, full tests, generated references, repository links and website build |

The full suite runs on three parallel Core runners, including the Viewer reader
and server tests and the installed-package test. Each runner executes its
assigned files serially. Local `npm test` still runs every
test file in one process per file with concurrency set to one.

To reproduce the full cold-cache sequence from the repository root, use a fresh
cache and install the packed Core in a temporary consumer before running tests.

```sh
(
  set -e
  package_dir=$(mktemp -d)
  trap 'rm -rf -- "$package_dir"' EXIT
  export npm_config_cache="$package_dir/npm-cache"
  npm ci --no-audit --no-fund
  npm run typecheck
  npm run pack:release -- "$package_dir"
  npm install --prefix "$package_dir/consumer" --prefer-offline --omit=dev --ignore-scripts --no-audit --no-fund "$package_dir"/*.tgz
  tar -xzf "$package_dir"/*.tgz -C "$package_dir" package/examples/harness-session/package.json
  npm install --prefix "$package_dir/package/examples/harness-session" --prefer-offline --no-save --ignore-scripts --no-audit --no-fund "$package_dir"/*.tgz
  npm test
)
```

`npm ci` can fetch the locked tarballs without caching the registry metadata that
an offline installation of the packed Core needs. The temporary consumer seeds
that metadata in the same cache used by the tests. Archive-based tests then
install offline. The by-name install test serves the candidate through a local
registry and can fetch public dependency metadata from npm.

For **Website CI**,
run `npm ci` inside `website/`, then
`BASE_PATH=/anyswarm SITE_URL=https://anyswarm.github.io npm run build`. The job
checks for both `dist/index.html` and `dist/zh/index.html`. The Pages workflow
deploys the merged site separately.

## Release verification

For a local candidate, record the clean source commit, Node and npm versions, the
`npm ci` and `npm run pack:release` commands, and the archive SHA-256. Use those
same tool versions when reproducing a candidate. The release pack script builds
and stages with `umask 022` and normalizes staged regular-file modes to `0755` for
executables and `0644` for other files, including files from restrictive checkouts.

Run the [Release workflow](../../.github/workflows/release.yml) manually with `publish_npm` off to verify a
candidate and download the two tarball filenames and their SHA-256 checksums from
the workflow artifact. The verifier installs the exact tarball through the website installer and installs it by package name through a local registry outside the checkout. It runs local setup, the README Quickstart with a controlled model, and the first SDK Harness through the SDK, JSONL RPC and foreground CLI. The README test checks actual file-tool bytes, CLI and installed Viewer agreement, and Sandbox deletion. Manual runs can verify a candidate with the same version as an existing release. After the source repository is
public and the release owner approves the tested revision, `LuNa-shi` pushes a
`v<version>` tag for the matching stable package version under the
[version-tag ruleset](https://github.com/AnySwarm/anyswarm/rules/28373821).

The workflow verifies that the candidate builds its Worker locally using the packaged SDK inputs and the host Pi installation. The published archives contain these build materials. The v0.4.0 SDK and its historical images keep their original artifact names and registry references.

The tag job uploads the verified versioned tarball, the byte-identical
`luna-shi-anyswarm.tgz` alias and `SHA256SUMS` to the tagged Release before
publishing it. An older stable tag can still be published as a pinned Release.
The CLI resolves the latest stable tag once and checks the corresponding versioned archive against its checksum.

v0.5.0 is the first supported release of `@anyswarm/core`. Check global npm installation, shell installation in the same prefix, and npm upgrades from supported releases.

After GitHub publication, the npm job downloads and verifies the same public
archive. It uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
registered to `AnySwarm/anyswarm` and `release.yml`. Direct `npm publish`
must be enabled for that publisher. The job publishes the current GitHub
Latest version and checks its public npm integrity and `latest` tag.

If the GitHub Release is available and npm publication needs a retry, use the
Release workflow dispatch from `main`:

```sh
gh workflow run release.yml --ref main -f publish_npm=true
```

Verify the installed SDK and CLI from npm by package name in an empty
directory. Download the npm tarball and compare its SHA-256 with the GitHub asset.
After both distributions are public, update the bilingual release page and
the documented version in `website/src/components/TopNav.astro`.
See [Release updates and documentation versions](release-and-docs-versioning.md)
for retry handling, Trusted Publishing and the proposed website version selector.

## Documentation changes

The website renders `docs/en/` and `docs/zh/` directly. Write relative Markdown file links so a guide works in GitHub; the site's Markdown transform converts them to routes at build time. Update both locales, navigation and any affected example README when changing a public entry point.

Keep the current architecture explanation beside its implementation. The SDK guide introduces a runnable workflow; API pages describe public exports; architecture chapters explain ownership, call order, state, failures and cleanup. Source links support these explanations. Avoid importing an internal helper in an example advertised as an installed SDK consumer.

## AnySwarm verification and synchronization

- Keep exact commit, environment, provider/model, checker and input identities for substantive evidence. Do not silently change the approved Issue, fixtures, acceptance thresholds or experiment budget.
- Use Kimi K3 (`PI_PROVIDER=kimi_proxy`, `PI_MODEL=k3`) by default for real Agent tests during development. When a formal experiment or acceptance run pins a different model, use the approved configuration for that run.
- Formal real-Agent research runs require the approval and registration described in [experiment workflow](experiment.md). Bounded in-scope debug probes and deterministic tests do not need a formal EXP ID.
- **Keep implementation progress and verification evidence in the originating GitHub Issue/PR.** At meaningful milestones, link the exact tested commit, evidence level and result, remaining gaps and next decision. Do not file separate updates after each debugging attempt. At Issue closeout, summarize the accepted behavior and unresolved limitations in the Issue/PR, and reconcile affected Architecture.
- Update the affected [Architecture](../architecture/INDEX.md) in the implementation PR: the owner must be able to understand the changed runtime without reading code. Include full prompt changes, state/contract/default/error effects and code-to-chapter mappings. Run `npm run docs:generate`, review its diff, then `npm run docs:check` and `git diff --check`. At Issue/stage closeout, reconcile the complete flow with the final merged revision and evidence; regeneration alone does not establish semantic accuracy.
- Do not merge, close unrelated Issues, or run unapproved paid experiments without explicit user permission. Retire obsolete documentation through Git history, not an `archive/` directory.

