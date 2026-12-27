# Development workflow

See [CONTRIBUTING.md](../../CONTRIBUTING.md) and [AGENTS.md](../../AGENTS.md)
for review responsibilities. The [architecture manual](../architecture/INDEX.md)
describes implementation behavior. Use the [SDK guide](../en/swarm-program.md)
and [glossary](../../GLOSSARY.md) for the public model.

## The development loop

1. Establish scope and acceptance in the relevant Issue or an explicit owner
   instruction. Use one Issue per complete implementation PR unless the owner
   requests a different split. A small documentation correction can go directly
   to a PR.
2. Use an isolated branch. Keep implementation, tests, both language guides,
   examples and architecture in the same change. Add user-visible changes to
   the root `CHANGELOG.md` under `Unreleased`. Only a release PR updates the
   formal package and lockfile versions and prepares bilingual release notes.
3. Run focused checks, review generated changes and fix failures within scope.
   Report the actual checks, artifact identity, evidence and known gaps in the PR.
4. Check both Core CI and Website CI before authorized merge. Consult the
   [CI ruleset](https://github.com/AnySwarm/anyswarm/rules/28146126) and
   [merge ruleset](https://github.com/AnySwarm/anyswarm/rules/28373790) for
   required checks and merge permissions. A push to main updates development
   documentation. Package publication requires separate authorization.

## Local setup and focused tests

Use Linux and Node.js 24 to match the full CI runner. The minimum supported
Node version is 22.19. The process tests use Python 3 and Linux process
supervision. Deterministic tests need no paid model or container engine.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run test:focus -- test/m1/wake.test.ts 'test/cutover/*.test.ts'
npm run docs:generate
git diff --check
npm run docs:check
```

The focused command accepts source paths or quoted globs under `test/`. It
rejects missing matches, builds once, and runs selected compiled files serially.
Review generated references together with the manual, including prompts, source
inventory and deployment restrictions. `npm test` rebuilds, checks documentation
and runs the full suite. Use this for suite-wide issues or whenever CI cannot
supply the needed evidence.

## Repository CI checks

[CI](../../.github/workflows/ci.yml) runs for PRs targeting main and for main
pushes. Reproduce routing with `bash .github/ci-scope.sh <base-commit>` from
the checked-out revision. Unknown paths or an unavailable base select full CI.

| Inputs | Checks |
| --- | --- |
| README, changelog, contributing guide, internal docs Markdown or architecture inventory | Generated references and links |
| Website, bilingual guides including Quickstarts, documentation images | Documentation plus website build, including the rendered stable installation commands |
| SDK, CLI, examples, tests, workflows or other inputs | Full candidate tests, type checks, documentation and website build |

The candidate job packs once and saves the archive, `SHA256SUMS` and
`source.json` for 14 days. A successful upload alone does not imply a passing
gate. Program, package and external consumer jobs verify this same archive.

- `npm run test:program`, `test:m2a`, `test:m2b`, `test:m3` and `test:m4` each
  compile their contracts and run the [acceptance gate](../../.github/test-program.mjs).
  The gate requires passing events for 50, 11, 15, 19 and 11 IDs respectively.
  Failed, skipped, pending or missing checks fail the gate.
- `npm run test:cutover` covers the CLI, repository boundaries, packaging,
  release controls and a cold local npm registry. It runs the top-level test
  files and the cutover directory.
- Node 22.19, 24 and 26 jobs install the tarball offline. The
  [installed verifier](../../.github/verify-installed-program.mjs) copies
  Program examples out of the package. It checks SDK entry points, autonomous
  and delegated runs, a TypeScript CLI run and independent record verification.

Reproduce full candidate checks without publishing from the repository root.

```sh
(
  set -eu
  candidate_dir=$(mktemp -d)
  export npm_config_cache="$candidate_dir/npm-cache"
  npm ci --ignore-scripts --no-audit --no-fund
  npm run typecheck
  candidate_archive=$(npm run --silent pack:release -- "$candidate_dir")
  export ANYSWARM_TEST_PACKAGE_ARCHIVE="$candidate_archive"
  export ANYSWARM_TEST_PACKAGE_SHA256="$(sha256sum "$candidate_archive" | cut -d ' ' -f 1)"
  npm install --prefix "$candidate_dir/consumer" --offline --omit=dev --ignore-scripts --no-audit --no-fund "$candidate_archive"
  node .github/verify-installed-program.mjs "$candidate_dir/consumer"
  for suite in program m2a m2b m3 m4 cutover; do npm run "test:$suite"; done
  npm run docs:check
  sha256sum "$candidate_archive"
)
```

The two `ANYSWARM_TEST_PACKAGE_` variables must travel together. Archive tests
verify the bytes before use. Record the checkout revision, working-tree state,
Node/npm versions and digest. The command leaves the temporary candidate
directory available for review.

## Website and documentation checks

The website prepares a stable snapshot selected by `website/docs-release.json`
and renders current `docs/en/` and `docs/zh/` under `/docs/next/` and
`/zh/docs/next/`. Use a checkout containing the referenced Git history.
Keep bilingual slugs and example links aligned. The [manifest procedure](release-and-docs-versioning.md#stable-and-development-documentation)
explains how stable documentation changes independently of main.

```sh
npm ci --prefix website
BASE_PATH=/anyswarm SITE_URL=https://anyswarm.github.io npm --prefix website run build
```

## Release verification

Dispatch [Release](../../.github/workflows/release.yml) with both publication
options off to verify a reviewed candidate. Use the
[CLI acceptance guide](release-cli-acceptance.md) to check the exact tarball
locally. The [release guide](release-and-docs-versioning.md) covers publication
approval, immutable versions, retries and stable documentation rollout.

## Coding agents and research runs

Follow [AGENTS.md](../../AGENTS.md) for worktree rules, scope, evidence and
authorization. The [experiment workflow](experiment.md) distinguishes bounded
implementation checks from formal research. Keep private data, model transcripts,
credentials and machine-specific paths out of Git. Do not expand a model budget,
merge a PR, close unrelated Issues or publish without owner authorization.
