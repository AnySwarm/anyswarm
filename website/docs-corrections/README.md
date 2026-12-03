# Corrections to released documentation

The stable site uses the immutable package and guide revisions in
../docs-release.json. Corrections here apply only to the public guides in that
snapshot. They do not copy current main APIs, implementation or examples into
released documentation. The build records each patch's SHA-256 in its public
documentation metadata.

The v0.5.1 installation patch removes the retired website shell installer,
pins npm commands to the documented version, and sends development source
builds to the next channel. It preserves v0.5.1's streaming terminal and CLI
behavior. The documentation revision afe5c160 only changes publication tooling,
documentation and publication tests relative to the v0.5.1 package revision;
the implementation and example sources remain those of that release.

Review corrections together with docs-release.json. A stale or non-applicable
patch fails preparation. When advancing the stable version, remove corrections
that are no longer applicable and review the chosen guide revision against the
new published package.
