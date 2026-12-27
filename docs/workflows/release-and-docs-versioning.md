# Releases and documentation versions

[Release](../../.github/workflows/release.yml) separates candidate checks,
publication and recovery. A merge into main can update development documentation
without publishing a package.

## Channels and version policy

| Surface | Meaning | Trigger |
| --- | --- | --- |
| main | Development source | Reviewed PR |
| Candidate | Installable archive pinned by revision and SHA-256 | Full CI or manual Release verification |
| npm `next` | Opt-in preview | Authorized manual `publish_next=true` on main |
| npm `latest` | Supported stable package | Approved release PR, matching tag, verification and publication |
| Website stable | Guides for the public stable package | Review the manifest and verify public availability |
| Website Next | Development guides, possibly ahead of npm `next` | Main documentation changes |

Ordinary PRs leave versions unchanged and record user-visible changes under
`Unreleased` in the root `CHANGELOG.md`. The release PR updates the manifest,
shrinkwrap, migration instructions and English and Chinese release notes.
Use a patch for compatible corrections. On the pre-1.0 line a new feature or
breaking change requires a new minor line. In particular, ship the removal of
the previous Runtime, CLI commands and project format with a migration notice
and a new minor version. Choose 1.0 when ready to commit to a stable API contract.

## 1. Verify a candidate without publishing

Use [CLI acceptance](release-cli-acceptance.md) or the [full CI procedure](development.md#repository-ci-checks)
for local checks. To verify a reviewed ref, keep both publication inputs off.

```sh
gh workflow run release.yml --ref main
```

The packer stages a public manifest and a production shrinkwrap with no runtime
dependencies. It omits development dependencies and checkout scripts. CI records
the source revision and digest because different candidates may share a version.
The Release job checks local and global installation, audits the consumer,
compiles a TypeScript Program against the installed declarations and runs the
[consumer checks](../../.github/verify-installed-program.mjs) outside the checkout.
It runs the full test suite and requires all milestone acceptance IDs against
the same frozen archive. It stages the versioned archive, an identical download
alias, `SHA256SUMS` and `source.json`. Retain the workflow result alongside the
artifact. These automated checks do not establish live model acceptance.

## 2. Publish an opt-in next version

Only an authorized maintainer should dispatch publication. The manual flags are
mutually exclusive and publication requires the public AnySwarm/anyswarm main
branch.

```sh
gh workflow run release.yml --ref main -f publish_next=true
```

The [release plan](../../.github/release-plan.mjs) derives a candidate version
from the next minor line, run ID and first 12 characters of the source SHA.
For example, source `0.7.0` could produce `0.8.0-next.123.g0123456789ab`.
Only the staged package and lockfile identities change. A rerun keeps the same
version. Prefer retrying the publication job with the exact verified artifact.
Stop if a rebuild yields different bytes for an existing version.

Preview publication uses npm `next` and checks that `latest` remains unchanged.
It creates no Git tag or GitHub Release. Pin the resolved version in a consumer
and preserve its lockfile. Select previews with `npm install --save-exact @anyswarm/core@next`.
Restore the stable CLI with `npm install -g @anyswarm/core@latest` in the same prefix.
Check for outstanding runs before changing CLI generations.

## 3. Prepare and publish a stable release

1. Prepare a release PR on main. Review compatibility, examples and release
   notes in both languages. Leave the website stable manifest on its published
   revision until the new package is verified.
2. Pass Core CI, Website CI and a manual Release verification on the reviewed
   revision. Record source, checks, artifact identity and missing evidence.
3. After approval and merge, the release owner creates the matching `vX.Y.Z`
   tag at the approved revision under the [tag ruleset](https://github.com/AnySwarm/anyswarm/rules/28373821).
   The tag must match the source package version. Stable packages require their
   own verification even if a preview of the same code was verified.
4. The tag workflow verifies and uploads `luna-shi-anyswarm-X.Y.Z.tgz`, its
   byte-identical `luna-shi-anyswarm.tgz` alias and `SHA256SUMS`. Older tagged
   releases remain available without displacing a newer GitHub Latest.
5. The npm job fetches GitHub Latest, verifies the release assets and publishes
   those exact bytes. A tag push skips npm if a different tag is Latest. The
   post-publication step checks both registry metadata and downloaded bytes,
   installs the exact version by name in two fresh npm prefixes and runs the
   Program, CLI and record-reader checks.
6. After confirming both distributions, promote the reviewed documentation
   manifest. Link the approved commit, release tag, SHA-256, npm version and
   channel, workflow run and website revision in the release record.

## Publication credentials and public verification

The npm Trusted Publisher is tied to `AnySwarm/anyswarm` and `release.yml`.
Only publishing jobs receive `id-token: write`. Keep publication out of PR checks
and long-lived credentials out of the repository. Stable and preview publishing
jobs share a concurrency boundary. To repeat only public verification, set the
recorded archive path, version and channel in the current shell.

```sh
ARCHIVE="$archive" VERSION="$version" DIST_TAG="$channel" node .github/verify-npm-release.mjs
```

## Failure and retry rules

| Observation | Action |
| --- | --- |
| Candidate validation fails | Fix the change and verify another candidate before publication |
| GitHub Latest exists but npm lacks this version | Retry the failed job with the same archive or use the manual stable retry below |
| The registry has not propagated yet | Resume bounded verification of the same version and bytes |
| The version is already present | Verify matching bytes. Stop on a mismatch |
| Preview publication failed | Retry its original job with the recorded artifact and version |
| A different channel changed unexpectedly | Stop and investigate. Tag repair requires maintainer authorization |
| Documentation failed after npm succeeded | Retry the reviewed website deployment only |
| Published code is wrong | Verify and publish a corrected new version while preserving historical bytes and tags |
| An older release finishes after a newer release | Keep GitHub Latest and npm `latest` on the newest supported line |

An authorized retry of the current GitHub Latest Program package reuses its
public archive. This path rejects a pre-cutover package before publishing. To
retry a historical release, review and rerun its matching original release job.

```sh
gh workflow run release.yml --ref main -f publish_npm=true
```

## Stable and development documentation

`website/docs-release.json` records a schema version, the exact stable npm
version, immutable package and documentation revisions, and ordered tracked
correction patches. Both revisions must identify the same package name and
version. A compatible documentation correction can use a different revision or
a tracked correction with reviewable identity. It leaves the package intact.

| Route | Source |
| --- | --- |
| `/docs/<slug>/`, `/zh/docs/<slug>/` | Stable manifest's compatible guides |
| `/docs/next/<slug>/`, `/zh/docs/next/<slug>/` | Current bilingual guides from main |

Build and check both channels with history available. Navigation, language
switches, search and downloads must stay in their selected channel. Before
promoting a release with changed guide routes or downloads, review the website
repository's navigation and download configuration. Apply site changes there
first, then sync the reviewed revision according to [AGENTS.md](../../AGENTS.md).
Pages deployment verifies the exact public package in the manifest. Historical
release sources remain available in Git.
