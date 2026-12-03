# Documentation website

Use Node.js 24 and run these commands from the repository root:

    npm --prefix website ci
    npm --prefix website run dev
    BASE_PATH=/anyswarm SITE_URL=https://anyswarm.github.io npm --prefix website run build

The first build prepares an ignored source snapshot from the immutable revisions
in `docs-release.json`. A normal clone contains those objects. In a shallow
clone, preparation prints the exact `git fetch --no-tags origin <revision>`
command for each missing object. Preparation and local builds require no npm
publish credentials, GitHub secrets, Docker or model access. A deployment
separately downloads and verifies the public package before publishing the site.

## Sources and channels

| Route | Source |
| --- | --- |
| `/docs/`, `/zh/docs/` | Compatible released guides pinned by `docs-release.json`. |
| `/docs/next/`, `/zh/docs/next/` | The current checkout's `docs/en/` and `docs/zh/`. |
| `/downloads/stable/v<version>/` | Examples from the manifest's package revision. |
| `/downloads/next/` | Examples from the current checkout. |
| `/docs-metadata.json` | Package, documentation and development revisions, correction hashes and route inventory. |

The configured `BASE_PATH` prefixes all routes. The version menu preserves the
language and page when it exists in the selected channel; otherwise it opens that
channel's overview. Language switching, search, pagination and documentation
links preserve the selected channel. Development docs can be ahead of the last
manually published npm `next` package.

`packageRevision` is the full commit of the published package tag.
`docsRevision` selects a reviewed, compatible guide revision and can advance
without republishing the package. It must still identify the same package
version. Downloaded examples and implementation links use `packageRevision`.
Optional reviewed patches in `docs-corrections/` only correct that released
guide snapshot; the build checks their application and records their hashes.
It never applies current main guides to stable implicitly.

The current stable selection is v0.5.2: package revision
`070b025305af5dcb96a9df11b74e91ff5f786964`, compatible guide revision
`2aa972ed94718e87bd00f351cce305adee94bb2e`, and the reviewed
`docs-corrections/v0.5.2-channels.patch`. Its example downloads use
`/downloads/stable/v0.5.2/`; the guide-only correction pins npm commands to
0.5.2 and directs current main source builds to Next.

To promote stable docs, update the manifest in a reviewed PR after verifying the
exact package is publicly installable. The Pages workflow verifies the public
npm tarball's integrity and GitHub release checksum, and checks that the release
tag matches `packageRevision`. It does not use a moving `latest` tag to select
the documentation source. A release completing or main changing can rebuild
next, but does not independently promote stable documentation.

## Verification

`npm --prefix website test` exercises immutable source selection, correction
failure, stale snapshot removal, unknown/mismatched revisions and channel-aware
Markdown links. Every build also verifies local links and anchors, both
languages, rendered channel selectors/search/navigation, and exact example
download contents. To repeat only preparation, use
`npm --prefix website run prepare:docs`.

To repeat the deployment's public package verification, run
`node website/scripts/verify-public-release.mjs` from the repository root.
This read-only check needs network access to npm and GitHub and the local
`v<version>` tag; fetch a missing tag with
`git fetch --no-tags origin tag v0.5.2` for the current selection.
