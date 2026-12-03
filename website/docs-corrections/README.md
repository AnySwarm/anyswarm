# Corrections to released documentation

The stable site uses the immutable package and guide revisions in
../docs-release.json. Corrections here apply only to the public guides in that
snapshot. They do not copy current main APIs, implementation or examples into
released documentation. The build records each patch's SHA-256 in its public
documentation metadata.

The v0.5.2 channel patch pins npm installation and update commands to the
documented version and sends development source builds to the next channel.
It changes only the English and Chinese Quickstart and SDK installation guides.
The published package, implementation links and example downloads come from
the v0.5.2 tag at `070b025305af5dcb96a9df11b74e91ff5f786964`.

The compatible documentation revision
`2aa972ed94718e87bd00f351cce305adee94bb2e` incorporates the v0.5.2 guide
corrections in PR #355. Relative to the package revision, it changes guide
version references and release summaries, the website version label, and
architecture documentation; SDK, CLI and example sources are unchanged.
Preparation copies only its public guides over the released package snapshot.

Review corrections together with docs-release.json. A stale or non-applicable
patch fails preparation. When advancing the stable version, remove corrections
that are no longer applicable and review the chosen guide revision against the
new published package.
