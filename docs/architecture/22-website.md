# 22. Public documentation website

The [website repository](https://github.com/AnySwarm/anyswarm-website) owns the Astro application. The [downstream copy](../../website/) publishes bilingual landing pages, SDK tutorials, collaboration guides, Blog, Changelog and the Quickstart. Its npm package has a separate lockfile. It renders a pinned stable documentation snapshot alongside development documentation from the checkout. It does not start a Runtime or connect to a model provider or private Run.

## Build and render

Use Node.js 24 for the supported development and CI commands; the website package requires at least 22.23.4. Run `npm ci` and `npm run dev` in `website/` for a local preview. Both development and build commands first prepare the documentation inputs. `npm run build` also runs the website's deterministic tests, produces `website/dist/`, and checks the rendered routes and content. `BASE_PATH` defaults to `/` and selects the URL prefix; the repository site uses `/anyswarm`. `SITE_URL` selects the site's origin. Both are build inputs, so changing the host or prefix requires a rebuild.

Website CI runs for the site, bilingual guides, documentation images and changes that require full Core verification. Checkout includes Git history for the pinned snapshots. CI installs the locked site dependencies and builds with `/anyswarm` and `https://anyswarm.github.io`. It does not upload or deploy the output. [CI triggers and permissions](31-program-cutover.md#distribution-and-verification)

### Stable inputs and development inputs

[docs-release.json](../../website/docs-release.json) is the explicit stable-version selection. It records a stable npm version, the full immutable `packageRevision`, a compatible immutable `docsRevision`, and an ordered list of tracked documentation correction patches. `scripts/docs-release.mjs` rejects moving refs, prerelease versions, duplicate corrections and correction paths outside the allowed directory. Both revisions must exist locally and identify `@anyswarm/core` with the selected version. Missing history fails with an exact `git fetch --no-tags origin <revision>` instruction; it never falls back to main.

`scripts/prepare-docs.mjs` creates a temporary snapshot under the ignored `website/.generated/` directory. `git archive` extracts the package revision, preserving its implementation and example sources. Only `docs/en/` and `docs/zh/` are then replaced by the selected documentation revision. Reviewed correction patches may update public Markdown guides only. Each patch must apply cleanly and its SHA-256 becomes part of the build metadata. The script compares the English and Chinese route lists, reserves `next` as a channel prefix, and replaces the previous stable snapshot so deleted pages cannot survive a rebuild. Temporary staging is removed even on failure.

This separates a documentation correction from an API change. The manifest does not prove semantic compatibility: review must establish that the selected guide revision and patches describe the package revision. For 0.6.0, the package and guides both come from the tagged revision. The stable correction pins the CLI and SDK installation examples in both languages to 0.6.0, including the writable-prefix CLI example. Explicit updates follow npm `latest`. Source links and downloadable examples always use the package revision, even when a later compatible documentation correction is selected.

The generated metadata contains the stable version, both stable revisions, patch hashes and available slugs. Next metadata contains the checkout's commit, dirty-tree indicator and guide slugs. `src/lib/docs.ts` exposes these inputs to the renderer; `/docs-metadata.json` publishes their provenance for readers and verification. None of the extracted historical source or generated metadata is committed.

### Routes, navigation and downloads

The content loader validates title, description, section and order in four collections. Stable English and Chinese guides render at `/docs/` and `/zh/docs/`; development guides render at `/docs/next/` and `/zh/docs/next/`. Each root serves the corresponding overview, and the explicit `/overview/` routes remain available. Only the current selected stable version and next are built; this is not an archive of every historical release.

Shared layouts preserve the channel through the sidebar, previous/next navigation, language switch and local search. The version menu preserves the language and slug when switching channels, falling back to overview when that page does not exist in the destination. The stable label comes from the manifest. The next banner identifies unreleased checkout documentation and its source revision; it explains that these guides can be newer than the last npm `next` publication. It does not claim that main and the current registry preview are identical.

The site uses Astro's Sätteri Markdown processor with `markdown-doc-links.mjs`. Authors keep repository-relative links such as `../runtime.md` in the Markdown shared with GitHub. The transformer resolves stable links against the prepared snapshot and next links against the checkout, rejects missing or out-of-root destinations, converts relative guide links to the corresponding language/channel route, honors explicit public stable and Next URLs, and pins implementation links to the relevant source commit. Query strings and fragments are preserved. External links and same-page fragments retain their meaning. The URL helper applies `BASE_PATH` to navigation, search, downloads and assets.

The stable snapshot supplies its historical SDK downloads. The two development download manifests only list a README pointing to [the Program examples](../../examples/swarm-program/). The downstream website expects both group names at build time. Neither group contains executable code or enters the SDK archive. The current guides link to the Program sources and show how to install the archive.

The landing pages retain the separately pinned global install and historical examples until an upstream site release. The development guides document the source build. [Distribution and verification](31-program-cutover.md#distribution-and-verification) explains why an old checkout is required for old Runs.

### Blog and changelog

Blog pages read the editorial Markdown from the checkout under `docs/{en,zh}/blog/`. Editorial content renders on the standalone `/blog/` and `/zh/blog/` routes and is excluded from both channels' guide inventories and search. Markdown links to a post lead to its standalone route. Essay illustrations in `website/public/blog/` resolve under the site base. The standalone changelog in each language renders the pinned stable release guide and changelog. The Next navigation links to the checkout changelog under the Next documentation routes. Missing required article or release content fails the build.

### Evidence boundaries

The landing page and stable guides include a static replay of historical SDK behavior. This bundle is an editorial asset. Its original exporter needs its historical checkout. Current Runs use exported Program records and offline verification. The old viewer cannot be used to validate the new records. No current application code, subscription cursor or SDK dependency is loaded by the static replay.

## Publish and recover

The [Pages workflow](../../.github/workflows/deploy-website.yml) starts after relevant main pushes, manual dispatch, or a successful tag-triggered Release run. Relevant paths include `website/`, public guides, the Program examples and download manifests and the workflow. Deployment requires the public `AnySwarm/anyswarm` repository and `main`. Main changes can update next documentation while stable remains selected by the manifest.

Before building, `scripts/verify-public-release.mjs` resolves the selected `v<version>` tag and requires it to equal `packageRevision`. It fetches that exact npm version, validates the package identity and registry tarball origin, downloads the bytes, verifies npm SHA-512 integrity, and compares their SHA-256 with the canonical versioned archive in that GitHub Release's `SHA256SUMS`. It also reads the archive's package manifest. A missing package, wrong tag, inconsistent bytes or unavailable public endpoint fails the build. The check uses thirty-second request deadlines and deletes its temporary archive directory in `finally`. It does not consult or move npm `latest` or GitHub Latest, so a newer release cannot silently advance stable documentation.

After verification, Pages supplies the site origin and base path. A locked Node 24 build produces the static artifact. The deploy job runs only after that build succeeds, uses the `github-pages` environment and publishes via Pages permission and an OIDC token. Each deployment replaces the entire site, so every artifact includes stable and next in both languages. Deployments share the Pages concurrency group. No package publication or sandbox setup occurs here.

The public site is `https://anyswarm.github.io/anyswarm/`. A failed build leaves the existing deployment available; a successful deploy records the URL. Correct the manifest, missing history, public distribution or build failure, then dispatch Pages on main and check both channels and locales. Stable promotion is an explicit reviewed manifest change after the exact package is publicly verified. [Release and documentation workflow](../workflows/release-and-docs-versioning.md)

## Content maintenance and rendered-link checks

The [documentation index](../INDEX.md) is the repository reading map. Current guides live under `docs/en/` and `docs/zh/` and feed next; stable guides are reproducibly derived from the manifest. The upstream website owns rendering, navigation, stable input selection and compatibility corrections. Add both language pages and update `src/lib/nav.ts` together. Keep SDK examples aligned with public exports. The [website README](../../website/README.md) explains local preparation and stable promotion.

After Astro generation, `scripts/check-links.mjs` walks the HTML output, resolves same-origin links and assets under the configured base, checks files and heading anchors, and compares language routes. `scripts/check-doc-channels.mjs` checks the stable and next identifiers, version links, language links, sidebar and search boundaries, homepage version, metadata and example download bytes. Deterministic website tests also exercise manifest rejection, missing or wrong-version history, stale patch failures and snapshot cleanup. Any failure blocks Website CI and Pages. External link reachability and browser interaction remain separate checks.

For the repository-prefix build, use `BASE_PATH=/anyswarm SITE_URL=https://anyswarm.github.io npm --prefix website run build`; build without a base override for root-path preview. `npm run docs:check` separately validates current repository-relative Markdown links, anchors and generated architecture references.
