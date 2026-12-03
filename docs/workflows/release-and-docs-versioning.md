# Releases and documentation versions

`main`, an installable candidate, npm `next`, and npm `latest` have separate
purposes. Development can continue without publishing every merged change.
The [Release workflow](../../.github/workflows/release.yml) owns verification and
publication; this guide explains when to use each path and how to recover.

## Channels and version policy

| Surface | Meaning | How it changes |
| --- | --- | --- |
| `main` | Current development source | Reviewed PRs merge after required CI |
| CI candidate archive | Installable bytes from one recorded source revision | Relevant CI or a manual verification run; no public npm publication |
| npm `next` | Opt-in prerelease for external testing | Authorized manual `publish_next=true` from `main` |
| npm `latest` | Current supported stable release | Approved release PR, matching stable tag, verification and publication |
| Stable website guides | Instructions compatible with the published stable package | Reviewed stable manifest inputs; deployment verifies the package exists |
| Next website guides | Current `main` instructions, possibly ahead of npm `next` | Main documentation changes |

A candidate may share its package version with the stable release; identify it
by source commit and archive SHA-256. A next package has its own prerelease
version, and its source may lag the moving Next documentation. Pin the exact
prerelease to reproduce a report, and consult its bundled docs when needed.

For the current pre-1.0 project, use a patch release for compatible fixes and a
new minor line for new capabilities or incompatible public API/CLI behavior. Explain incompatible
changes and migration steps. Do not use the `0.x` label as a reason to silently
break users in a patch. Move to 1.0 when ready to commit to the stable API contract
specified by [SemVer](https://semver.org/spec/v2.0.0.html).

Ordinary PRs do not bump formal package versions. Add user-visible changes under
`Unreleased` in the root `CHANGELOG.md`, the canonical pending-change record.
The release PR consolidates these entries into the English and Chinese changelogs
and release notes. Ordinary PRs update affected bilingual usage guides, without
having to maintain three copies of every pending note. Documentation corrections
and internal changes alone do not require a package release.

## 1. Verify a candidate without publishing

Use Node.js 24 and the locked dependencies. Pack with `npm run pack:release`,
then verify that exact archive outside the checkout. The pack script stages the
public manifest and production lockfile while preserving development build
materials; it does not publish anything.

```sh
npm ci --ignore-scripts
candidate_dir=$(mktemp -d)
npm run pack:release -- "$candidate_dir"
sha256sum "$candidate_dir"/*.tgz
```

The [development workflow](development.md#repository-ci-checks)
describes the full cache preparation and frozen package tests. CI preserves the
archive, `SHA256SUMS` and `source.json`. The full test shards consume that same
archive. Record the CI result separately from artifact availability.

For the full release verifier, dispatch the workflow with both publication flags
off. Select the reviewed branch or use `main`:

```sh
gh workflow run release.yml --ref main
```

This performs candidate-only verification. Native setup, controlled-model
Quickstart and installed SDK checks require the workflow's Docker environment.
See [CLI acceptance](release-cli-acceptance.md) for manual host and upgrade checks.

## 2. Publish an opt-in next version

After the owner authorizes preview publication, dispatch from `main`:

```sh
gh workflow run release.yml --ref main -f publish_next=true
```

`publish_next` and `publish_npm` cannot both be true. The workflow rejects next
publication from another ref. A normal main push does not publish either channel.

The workflow derives a version from the source's next minor line, run ID and
source SHA. For example, source version `0.5.2` can produce
`0.6.0-next.47107907008.g070b025305af`. The `g` prefix makes the SHA component a
valid nonnumeric SemVer identifier. A rerun of the same workflow run retains the
same version identity. Prefer rerunning the failed publication job so it downloads
the already verified artifact. Rerunning all jobs can rebuild the candidate; if
that produces different bytes for an existing version, publication must stop.
The formal source manifest and lockfile stay unchanged;
the override is applied only in the packed staging directory. Preview numbering
does not decide the eventual stable release version.

The next candidate is verified before it is published with `--tag next` through
the existing trusted publishing workflow. It has no stable Git tag or GitHub
Latest release. The publication path verifies that npm `latest` is unchanged,
then downloads the public registry tarball, checks its identity and installs the
exact version in fresh consumers. Stable and next publication share the
publication concurrency boundary.

Testers explicitly select this channel:

```sh
npm install -g @anyswarm/core@next
anyswarm --version
```

For a project SDK, use `npm install --save-exact @anyswarm/core@next` and commit
the lockfile. Report the resolved version rather than just the moving `next`
tag. Return the CLI to the supported release with
`npm install -g @anyswarm/core@latest`, using the same npm prefix.

## 3. Prepare and publish a stable release

1. Prepare one release PR from `main`. Update the package and lockfile versions,
   release notes, affected examples, Worker/backend compatibility information,
   and migration instructions. Both language guides must describe the resulting
   behavior. Keep the stable website manifest on the currently published version
   until the new distribution is verified.
2. Review the merge candidate with required Core and Website CI. Run the manual
   Release verifier against the reviewed revision. Preserve its source identity
   and record any manual host acceptance required for the changed paths.
3. After approval and merge, the release owner creates a matching `vX.Y.Z` tag at
   the approved revision under the [tag ruleset](https://github.com/AnySwarm/anyswarm/rules/28373821).
   The workflow requires a stable tag matching the source package version.
4. The tag workflow packs and verifies its final candidate. It uploads the
   versioned tarball, the byte-identical `luna-shi-anyswarm.tgz` alias, and
   `SHA256SUMS` to the tagged GitHub Release. npm publication uses those public
   verified bytes; it must not manufacture another tarball with `npm pack`.
5. The npm job publishes the current GitHub Latest release, then verifies public
   registry metadata, downloads the actual `dist.tarball`, checks its digest,
   and installs the exact package by name in an empty project and an isolated
   global npm prefix. It verifies the root SDK import and CLI version. A registry
   metadata response alone does not complete this step.
6. Once both distributions pass, review the stable documentation manifest and
   deploy the compatible guides. Record the source commit, tag, archive SHA-256,
   npm version/channel, workflow run and website revision in the release record.

A next prerelease cannot become a stable version just by relabeling its bytes:
the stable package has a different manifest version and must pass verification
as its own candidate. Preserve byte identity across the distribution channels
for each individual version.

An older stable tag can remain a pinned GitHub Release. The current npm workflow
publishes GitHub Latest and does not automatically backport or promote an older
API line over it. Any future maintained older npm line needs its own explicit
channel policy.

## Publication credentials and public verification

The existing npm Trusted Publisher is bound to `AnySwarm/anyswarm` and
`release.yml`. Both stable and next publication use that workflow and its
`id-token: write` job; the configured publisher must permit direct `npm publish`.
Do not copy a long-lived token into the repository or run publication from a PR
check. Follow [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
when changing publisher settings.

The post-publication verifier can also check an already public exact package:

```sh
ARCHIVE=/absolute/path/to/verified.tgz VERSION=0.6.0-next.47107907008.g070b025305af DIST_TAG=next node .github/verify-npm-release.mjs
```

Use the recorded version, dist-tag and archive for the actual run. This command
checks a publication; it does not publish a package. Registry availability can
lag acceptance. Resume verification against the same version and bytes rather
than creating a new release solely because propagation exceeded a timeout.

## Failure and retry rules

| Failure point | Recovery |
| --- | --- |
| Candidate checks fail before publication | Fix the change and verify another candidate; do not describe it as released |
| GitHub Latest exists, npm missing | Rerun the npm job or dispatch `publish_npm=true` from `main`; reuse the public GitHub archive |
| npm accepted the version but it is not public yet | Resume bounded polling and public verification with the same version and bytes |
| The npm version already exists | Download it and compare bytes; equal bytes can resume verification, different bytes must stop the workflow |
| A next publication job needs a retry | Rerun that failed job to reuse the verified artifact and version identity; a rerun that rebuilds different bytes must stop for an existing version |
| Next is published and `latest` changed unexpectedly | Stop and inspect the registry/publishing race; do not report channel isolation as successful |
| Verified package has the wrong dist-tag | An authorized maintainer restores the intended tag after checking version and bytes; publishing permission does not imply arbitrary tag-management permission |
| npm succeeds but documentation deployment fails | Retry the tracked documentation deployment; do not republish npm |
| Published code is wrong | Publish a corrected new version after verification; preserve old tags and package bytes |
| A stable release finishes after a newer stable release | Preserve GitHub Latest and npm `latest` on the newest intended supported line |

To retry publication or verification for the current GitHub Latest release:

```sh
gh workflow run release.yml --ref main -f publish_npm=true
```

Published name/version pairs cannot be overwritten. The
[npm publish reference](https://docs.npmjs.com/cli/v11/commands/npm-publish/)
explains immutable versions and dist-tags. Keep the GitHub assets intact for
recovery; a successful npm step does not justify replacing them.

## Stable and development documentation

`website/docs-release.json` is the reviewed link between released software and
its instructions. It records:

- `schemaVersion`: manifest format.
- `version`: exact publicly available stable npm version.
- `packageRevision`: immutable source revision for that package.
- `docsRevision`: immutable compatible documentation revision.
- `corrections`: ordered tracked `website/docs-corrections/*.patch` files applied
  to that documentation snapshot; the preparation output records their hashes.

Package and documentation revisions may differ when instructions were corrected
after the package release. Both pinned revisions must identify the manifest's
package name and version. Use a tracked correction when a compatible fix comes
from a later source line. Each correction remains reviewable and its identity
is checked by the website preparation process. Updating these inputs does not
require a package bump.

| Route under the site base | Content |
| --- | --- |
| `/docs/<slug>/`, `/zh/docs/<slug>/` | Stable manifest's compatible guides |
| `/docs/next/<slug>/`, `/zh/docs/next/<slug>/` | Current main guides, explicitly marked Next |

The website build prepares ignored snapshots from the pinned revisions. Every
build contains both channels. Navigation, language switching, search and example
source links preserve the selected channel; the Next label does not claim that
every main change is already on npm `next`.

For a stable documentation correction, keep the package version and revision,
select a reviewed compatible docs revision or add a tracked correction, then
review the stable and Next outputs. For a new stable release, change the manifest
only after the exact public npm package passes verification. Pages deployment
checks the manifest's package rather than using the mere existence of GitHub
Latest as proof. A main-only CLI/API change therefore updates Next without
silently changing stable instructions.

The current site maintains one supported stable channel and one development
channel. Historical release source and documents remain in immutable Git refs;
this workflow does not promise a website route for every old patch release.
