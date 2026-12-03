# Release updates and documentation versions

Research as of 2026-12-01 against repository revision `40132bd47c0609b4149a106f1b97d83f277dd6d4`.

`@anyswarm/core@0.5.0` is the first formally supported release. The previous package's release artifacts stay in GitHub history.

## Observed release and website behavior

- [Release workflow at the baseline](https://github.com/AnySwarm/anyswarm/blob/40132bd47c0609b4149a106f1b97d83f277dd6d4/.github/workflows/release.yml) accepts stable `vX.Y.Z` tags matching `package.json`. It packs once, tests that archive outside the checkout, verifies an installed First Harness, and uploads checksums and two byte-identical archive names. A tag push publishes those assets as a GitHub Release. A manual workflow dispatch verifies a candidate without publishing it. The npm command is **dry-run only**; the publishing job has no `id-token: write`. Publishing to npm is a separate step.
- [Website deployment at the baseline](https://github.com/AnySwarm/anyswarm/blob/40132bd47c0609b4149a106f1b97d83f277dd6d4/.github/workflows/deploy-website.yml) runs for relevant main changes and successful tag Release workflows. It checks that a public latest GitHub Release contains the installer archive, then builds the current main checkout. A main-only API change can reach the documentation before the corresponding SDK release.
- [Top navigation](https://github.com/AnySwarm/anyswarm/blob/40132bd47c0609b4149a106f1b97d83f277dd6d4/website/src/components/TopNav.astro) displays a generic Releases link. [Documentation URL helpers](https://github.com/AnySwarm/anyswarm/blob/40132bd47c0609b4149a106f1b97d83f277dd6d4/website/src/lib/i18n.ts) encode language and page slug.

## Version policy

“First formal release” is a project support decision. SemVer still treats `0.y.z` as initial development, and reserves the stable public API commitment for `1.0.0`. Published versions must not change. For AnySwarm before 1.0, use `0.5.1` for compatible fixes and `0.6.0` for a new API line. Include migration instructions for incompatible changes. Use `1.0.0` when committing to a stable API contract. [SemVer specification](https://semver.org/spec/v2.0.0.html)

## Release procedure

1. Prepare one release PR from current main. Update package and lockfile versions, affected examples, Worker compatibility information, README, both languages, and migration notes. Confirm installed examples come from the exact candidate archive. Keep unshipped APIs out of the supported-release guides.
2. Verify the reviewed head with required Core and website CI. Run the manual Release workflow to verify its package candidate. After approval and merge, the release owner creates the matching stable tag at the approved merged revision under the repository's tag rules.
3. Wait for the tag Release workflow. Download the **published** GitHub Release archive and `SHA256SUMS`, check the checksum and package name/version, and preserve those bytes as the canonical release candidate. Do not run `npm pack` again to manufacture the npm input.
4. The tag workflow publishes that exact archive to npm after GitHub publication. To retry the current GitHub Latest release, dispatch the Release workflow from `main` with `publish_npm` enabled. [Release verification](development.md#release-verification)
5. Poll the public registry for the exact version with a bounded timeout, download its `dist.tarball`, and compare its SHA-256 with the GitHub asset. Verify `dist.integrity`, then install that version by package name in a fresh project and in an isolated global npm prefix. Verify the SDK import, the `anyswarm` executable, install warnings and the production audit. npm scans packages before public availability. If the version is still pending after the verification timeout, resume verification later using the same archive. [npm publish-time scanning](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/)
6. After the new package is publicly installable, update the bilingual stable guides and version label and verify the Pages deployment. Check npm `latest` and the homepage npm command, and compile the affected examples from the installed SDK. Record the source commit, tag, archive SHA-256, npm version, CI run and deployed Pages revision separately. A GitHub Release, a public npm package and a deployed website are distinct milestones.

`npm publish` accepts an existing tarball. The name/version pair cannot be reused, even after unpublishing. Its default distribution tag is `latest`. For maintenance patches on an older line, select a separate dist-tag to preserve the current `latest`. [npm publish reference](https://docs.npmjs.com/cli/v11/commands/npm-publish/)

## Trusted Publishing configuration and validation

Use GitHub-hosted runners, Node ≥22.14 and npm ≥11.5.1. Bind npm's trusted publisher to `AnySwarm` / `anyswarm` / `release.yml`; the optional environment must match the publishing job. Grant that job `id-token: write`, configure the npm registry, and explicitly allow direct `npm publish` in npm's UI. Verify the setup with the next approved release. New configurations need their first successful OIDC publish within **two days** of creation. Recreate an expired configuration before publishing. Independent `npm dist-tag` changes need their own permission and a supported CLI. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)

## Failure and retry rules

Use these recovery steps when GitHub publication, npm publication, or verification fails.

| Failure point | Recovery |
| --- | --- |
| Verification fails before publication | Fix and review the candidate. Do not claim a release exists. |
| GitHub Latest exists, npm missing | Rerun the failed npm job or dispatch from `main` with `publish_npm` enabled. The job reuses the public archive and checksum. |
| npm accepted publication, public registry still pending | Poll within a fixed limit, then report pending. Resume verification later; do not overwrite or increment versions solely for propagation delay. |
| npm version exists on retry | Download it and compare bytes. If equal, skip publication and resume remaining steps. If different, stop and investigate; never treat matching name/version alone as proof. |
| Matching npm bytes exist under a different dist-tag | Verify the registry and have an authorized npm maintainer promote the correct version. The release job only grants direct publishing. |
| npm succeeded, GitHub or Pages failed | Retry finalization/deployment with the same verified package and pinned documentation inputs. Do not republish npm. |
| Published code is incorrect | Release a new patch or API line with a correction. Do not move the old tag or replace published package bytes. |
| Older maintenance release finishes later | Keep `latest` on the newest supported line. Serialize promotions and compare semantic versions before changing the dist-tag. |

The workflow preserves the original archive across both channels.

```text
protected tag → verify archive → publish GitHub Release → publish same archive to npm
                      main dispatch with publish_npm → reuse GitHub Latest archive
```

Keep the GitHub release intact if npm needs a retry. Check the npm registry for
the published digest and tag before updating the stable version documentation.

## Website recommendation

For the current single supported API line, display **v0.5.0**. Before publishing a second API line that needs different guides, add a version selector and freeze each released set of docs. Docusaurus documents the snapshot pattern and its maintenance cost. The existing Astro site can use the same pattern. [Docusaurus versioning](https://docusaurus.io/docs/versioning)

Proposed routes under the site base.

| Route before the configured site base | Meaning |
| --- | --- |
| `/docs/<slug>/`, `/zh/docs/<slug>/` | Latest supported released documentation aliases. |
| `/docs/v0.5.0/<slug>/`, `/zh/docs/v0.5.0/<slug>/` | Frozen exact release snapshot. |
| `/docs/next/<slug>/`, `/zh/docs/next/<slug>/` | Main documentation, explicitly marked unreleased. |

Maintain an explicit release manifest containing package version, immutable package tag/SHA, documentation source SHA and support status. Build each historical route from its pinned documentation revision. The `v0.5.0` tag predates corrections to the npm instructions. Use a reviewed documentation revision compatible with the released package and record both revisions. Publish any correction to a historical snapshot as a tracked documentation revision.

Preserve the chosen version in sidebar links, previous/next links, article links, search results and example downloads. Language switching preserves **version and slug**. Version switching preserves **language and slug** when the page exists and goes to the selected version’s overview otherwise. Search uses the selected version by default. The label names the version of the documents being displayed.

Group the menu by API line. A compatible patch can share its line’s guides. Keep the exact tag and docs source in the manifest for each release. If a patch needs materially different instructions, publish a snapshot for it. Keep exact version URLs pinned once published.

Every Pages deployment must include all retained version routes in its uploaded site artifact. Deploying only the newest snapshot would remove older routes from the deployed site. Preserve sources through Git tags/pinned revisions and build inputs; no repository `archive/` directory is needed. The deployment must gate the stable alias on verified release inputs rather than fetching moving main as its source of released API documentation. [GitHub Pages custom workflow and artifact deployment](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

To verify the selector, build both languages for two pinned versions. Open old URLs directly, switch languages and versions on shared and removed pages, and check search and example downloads. Deploy a newer version and confirm old routes and content hashes remain available.
