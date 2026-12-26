# Development workflow

Develop and merge focused changes on `main`; verify installable candidates before
publication; group stable releases when their changes are ready for users.
[CONTRIBUTING.md](../../CONTRIBUTING.md) is the contributor entry point.
[AGENTS.md](../../AGENTS.md) adds the owner/Agent decision boundary and architecture
requirements for coding agents.

## The development loop

1. Establish the problem and acceptance in the relevant Issue or explicit owner
   instruction. A small documentation correction can go directly to a PR.
   Keep one Issue per complete implementation PR unless the owner asks otherwise.
2. Create an isolated branch or worktree. Implement the change together with
   relevant tests, public instructions, examples and architecture explanation.
3. Run focused checks while iterating. Review the behavior and the generated
   documentation diff, and fix failures within the authorized scope.
4. Open a focused PR with actual verification results. Required Core and Website
   CI check the merge candidate; installed-package checks use the recorded archive.
5. After review and authorized merge, continue development on `main`. Ordinary
   PRs leave formal package versions unchanged and add user-visible changes to
   the root `CHANGELOG.md` `Unreleased` section. This is the canonical pending
   record; a release PR prepares the bilingual changelogs. A main push does not
   publish a stable npm version.
6. For opt-in external testing, a maintainer can separately authorize a manual
   `next` publication. A stable release uses a release PR and a matching tag.
   See [release and documentation versioning](release-and-docs-versioning.md).

Use the [architecture manual](../architecture/INDEX.md), [Runtime](../en/runtime.md),
[SDK reference](../en/reference/api.md) and [GLOSSARY](../../GLOSSARY.md) for the
current implementation. Reviewed designs and the full Issue discussion define
intended changes. Keep progress and evidence in the Issue/PR. Update affected
architecture in the implementation PR; a source link does not replace the
explanation of behavior.

## Local setup and focused tests

Use Node.js 24 to match CI. The declared package minimum is 22.19. Install locked
dependencies with `npm ci --ignore-scripts`; deterministic checks do not need a
model account or a running Sandbox.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run test:focus -- test/core-input-ledger.test.ts test/core-pi-input.test.ts
npm run test:focus -- 'test/core-thinking-*.test.ts'
git diff --check
```

Pass source test paths or quoted globs under `test/`. The focused command rejects
missing or unmatched selections and matches outside `test/`, builds once, then
runs the selected compiled files serially. Choose the affected behavior and its
callers. `npm run build` refreshes JavaScript and declarations under `dist/`;
local CLI entry points use `dist/scripts/`.

`npm run docs:check` builds before checking documentation. `npm test` builds and
checks documentation before the full local suite. Run the full suite locally
when required by the Issue, when reproducing a suite-wide failure, or when CI
cannot provide the required evidence. Report unrun checks rather than marking
all template boxes regardless of relevance.

Native integration tests have their own opt-in variables and environment
requirements in [the test guide](../../test/README.md). A controlled-model test
can verify transport and tool behavior without a paid provider; it does not prove
performance with a real model or support on an untested host.

## Repository CI checks

[CI](../../.github/workflows/ci.yml) runs on PRs targeting `main` and pushes to
`main`, using Linux and Node.js 24. A newer push cancels the previous run for the
same PR. The [CI ruleset](https://github.com/AnySwarm/anyswarm/rules/28146126)
requires `Core CI`, `Website CI`, and a PR, including for the owner. The
[merge ruleset](https://github.com/AnySwarm/anyswarm/rules/28373790) allows only
`LuNa-shi` to merge. Collaborators can push feature branches and open PRs.

From the checkout under test, run `bash .github/ci-scope.sh <base-commit>` to see
the selected jobs. An unavailable base or unknown path selects full coverage.

| Changed inputs | Checks |
| --- | --- |
| README, internal Markdown or architecture inventory | Generated references and repository links |
| Website, bilingual guides or documentation images | References, links and website build |
| Homepage npm command or either Quickstart | Website build, focused npm command checks and documentation checks |
| Core, tests, workflow or other inputs | Typecheck, full tests, references, links and website build |

For full Core CI, one job packs the candidate. The Swarm Program job and three
regression shards verify the same candidate SHA-256 and run separate suites.
Use `npm run build && npm run test:program` for the 50 M1 acceptance IDs.
Each contract must execute. Adding a new ID requires a corresponding check
in the [contract runner](../../.github/test-program.mjs). The installed SDK
matrix runs autonomous and delegated Programs on Node 22.19, 24 and 26.
The workflow preserves the archive with `SHA256SUMS` and `source.json`; use the
run's Core CI result to determine whether verification passed. An uploaded
candidate by itself is not a successful release.

`ANYSWARM_TEST_PACKAGE_ARCHIVE` and `ANYSWARM_TEST_PACKAGE_SHA256` bind frozen
package tests to the candidate. They must be present in the selected CI/release
paths, so archive-based installation and eject checks do not silently skip.
Source tests and installed-package tests answer different questions: the latter
also check the files, lockfiles, exports and commands that a user receives.

The full Linux cold-cache sequence can be reproduced from the repository root:

```sh
(
  set -e
  candidate_dir=$(mktemp -d)
  export npm_config_cache="$candidate_dir/npm-cache"
  npm ci --ignore-scripts --no-audit --no-fund
  npm run typecheck
  candidate_archive=$(npm run --silent pack:release -- "$candidate_dir")
  export ANYSWARM_TEST_PACKAGE_ARCHIVE="$candidate_archive"
  export ANYSWARM_TEST_PACKAGE_SHA256="$(sha256sum "$candidate_archive" | cut -d ' ' -f 1)"
  npm install --prefix "$candidate_dir/consumer" --prefer-offline --omit=dev --ignore-scripts --no-audit --no-fund "$candidate_archive"
  tar -xzf "$candidate_archive" -C "$candidate_dir" package/examples/harness-session/package.json
  npm install --prefix "$candidate_dir/package/examples/harness-session" --prefer-offline --no-save --ignore-scripts --no-audit --no-fund "$candidate_archive"
  npm test
  sha256sum "$candidate_archive"
)
```

This leaves the candidate directory available for reproduction. Record the clean
source commit, Node/npm versions, archive and checksum. `npm ci` can fetch locked
tarballs without caching the registry metadata needed for an offline consumer
install. The temporary consumer seeds that metadata; the by-name test serves the
candidate through a local registry. These checks do not publish to npm.

## Website and documentation checks

The default `/docs/` and `/zh/docs/` guides come from the stable manifest in
`website/docs-release.json`. Current `docs/en/` and `docs/zh/` render under
`/docs/next/` and `/zh/docs/next/`, marked as development documentation. Keep both
languages, navigation and affected example READMEs aligned.

```sh
npm ci --prefix website
npm --prefix website run dev
BASE_PATH=/anyswarm SITE_URL=https://anyswarm.github.io npm --prefix website run build
```

The website prepares the manifest's immutable source snapshots for its build.
Use a Git checkout containing the pinned revisions; CI fetches the required
history. Review both channels when changing navigation or rendering. A stable
guide correction updates its reviewed documentation inputs without changing the
npm version. See [the manifest procedure](release-and-docs-versioning.md#stable-and-development-documentation).

Write relative Markdown file links so guides work on GitHub; the website
transforms them to the selected language and channel. Examples advertised as
installed SDK consumers must use public package exports and the source bundled
with that same package.

For implementation changes, update the architecture narrative, full affected
prompt text and source inventory. Run `npm run docs:generate`, inspect the diff,
then run `npm run docs:check` and `git diff --check`. Generation checks coverage
and drift; it does not approve the semantic description.

## Release verification

Run the [Release workflow](../../.github/workflows/release.yml) manually with
both `publish_next` and `publish_npm` off to verify a candidate without publishing.
For example:

```sh
gh workflow run release.yml --ref main
```

The verifier uses the exact packed archive outside the checkout: global install,
by-name install through a controlled registry, frozen install/eject tests, local
setup, the README Quickstart and the first SDK Harness with a controlled model.
The native checks require Docker/OpenSandbox and an executor; a local environment
without them cannot supply that evidence. Record the limitation and use the
workflow's native verification results before a release.

The release pack script builds and stages with `umask 022`, normalizes file modes,
and bundles Worker build materials. Candidates can share a version with an
existing release, so archive SHA-256 and source commit remain essential.
The [CLI acceptance guide](release-cli-acceptance.md) covers manual host, upgrade
and interactive checks that supplement automation.

Authorized preview publication uses `publish_next=true` from `main`. Stable
publication uses an approved `vX.Y.Z` tag; `publish_npm=true` retries the current
GitHub Latest archive on npm. The two manual publication flags are mutually
exclusive. All publication, public-registry verification, documentation promotion
and recovery details belong to the [release guide](release-and-docs-versioning.md).

## Coding agents and research runs

Coding agents follow [AGENTS.md](../../AGENTS.md), including the documented
worktree layout and owner decisions. Use installed Matt Pocock engineering skills
when available and relevant, without claiming an unavailable skill ran. Those
skills are not a prerequisite for human contributors.

Keep experiments within the approved provider/model, inputs, checker, budget and
time limits. Use Kimi K3 (`PI_PROVIDER=kimi_proxy`, `PI_MODEL=k3`) for real-Agent
development tests when the existing authorization permits it; a pinned experiment
configuration takes precedence. Formal research follows the
[experiment workflow](experiment.md). Bounded authorized deterministic checks and
diagnostic probes do not require an EXP ID or a report after each iteration.

Keep raw conversations, credentials, private state and local paths out of Git.
At meaningful milestones, record exact revisions, verification evidence and
remaining gaps in the originating Issue/PR. Do not merge, publish, close unrelated
Issues, or expand paid experiments without the owner's authorization.
