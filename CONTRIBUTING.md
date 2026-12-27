# Contributing to AnySwarm

Contributions can improve the SDK, CLI, Swarm Programs, adapters, documentation, tests,
or the experience of installing and running AnySwarm.

## Start with a problem

- Report reproducible bugs through [GitHub Issues](https://github.com/AnySwarm/anyswarm/issues).
  Include the actual package version, installation source, relevant environment,
  minimal steps, and expected result.
- Small documentation corrections can go directly to a PR. For behavior changes,
  public APIs, integrations, or architecture changes, agree on the problem and
  scope in an issue first. Link the relevant issue from the implementation PR.
- Describe a use case for a feature request. An implementation proposal is optional.
- Follow [SECURITY.md](SECURITY.md) for vulnerabilities. Keep credentials,
  private prompts, and raw Run directories out of issues and commits.

## Develop and verify a change

Fork the repository, clone your fork, and create a branch for your change.
Use Node.js 24, matching CI. The declared minimum is Node.js 22.19.

```sh
git clone https://github.com/YOUR-USERNAME/anyswarm.git
cd anyswarm
git switch -c fix/short-description
npm ci --ignore-scripts
npm run typecheck
npm run test:focus -- test/cutover/cli.test.ts
```

`test:focus` builds the project and runs the selected test files. Select the
changed behavior and its affected callers. The example checks the Program CLI.
Deterministic tests require no model credentials. For the full suite use Linux
with procfs, pidfds and a compatible `/usr/bin/python3` for process supervision.
Review the [trust model](SECURITY.md) before running custom Programs or adapters.

Run `git diff --check` before opening a PR. Run `npm run docs:check` when checking
documentation or generated references. Use `npm test` for a full local run when
needed. Required GitHub CI provides the full merge checks. See the
[development workflow](docs/workflows/development.md) for test selection and
cold-cache package verification.

When Core CI selects the full suite, it preserves the candidate package and
records its source and SHA-256. Installed-package tests use that archive, so
packaging regressions can be found before publication. Keep the archive identity
when reproducing a candidate. It may share its displayed version with a release.

## Find the relevant code

| Path | Purpose |
| --- | --- |
| `src/` | Program SDK, Host, analysis and adapters |
| `scripts/` | CLI and development tooling |
| `examples/swarm-program/` | Programs and deployment examples |
| `test/` | Tests and controlled fixtures |
| `docs/en/`, `docs/zh/` | Public guides |
| `docs/architecture/` | Current implementation manual |
| `website/` | Downstream copy of the website and stable documentation manifest |

Start with the affected code and tests. Use [docs/INDEX.md](docs/INDEX.md) and
[GLOSSARY.md](GLOSSARY.md) for navigation and terminology.

## Documentation changes

Update English and Chinese user instructions when public behavior changes.
Current guides in `docs/en/` and `docs/zh/` feed the site's **Next** channel.
The default stable guides come from the reviewed immutable inputs in
`website/docs-release.json`. Keep main-only features out of the stable guides.

[AnySwarm/anyswarm-website](https://github.com/AnySwarm/anyswarm-website) owns
website pages, layouts, frontend code and public assets. Submit those changes to
that repository first. The `website/` directory here is a downstream copy and
must be synchronized from a reviewed upstream revision. SDK guide sources remain
under `docs/en/` and `docs/zh/` in this repository. The site's development guides
use `/docs/next/` and `/zh/docs/next/`.

Update the affected architecture explanation with implementation changes.
When adding, moving, or removing production files under `src/`, `scripts/`,
`website/`, or `.github/workflows/`, update
`docs/architecture/source-map.json` as needed. Regenerate and check the architecture references.

```sh
npm run docs:generate
npm run docs:check
```

Review the generated diff as well as the check result. See
[release and documentation versioning](docs/workflows/release-and-docs-versioning.md)
for a correction to stable guides.

## Open a pull request

Open the PR against `main`. Keep it focused on one problem and explain the
problem, resulting behavior, related issue, commands actually run, and any
remaining limitations. Add focused regression coverage for behavior that can
regress. State which checks or environments you did not verify and why.

Update affected guides, examples and architecture in the same PR. Put user-visible
changes in the root `CHANGELOG.md` `Unreleased` section. It is the canonical
pending-change record. The release PR consolidates it into the English and Chinese
changelogs. Ordinary PRs still update affected bilingual usage instructions.

**Leave formal package versions unchanged in ordinary PRs.** Merging a change
into `main` does not publish a package. A release PR groups changes, updates
versions and migration notes, and prepares the stable tag. A maintainer can
separately publish an opted-in preview to npm `next` after candidate verification.
See the [release workflow](docs/workflows/release-and-docs-versioning.md).

The maintainer reviews and merges PRs after the required checks pass. Push review
follow-ups to the same branch. Coding agents also follow [AGENTS.md](AGENTS.md).
Human contributors do not need a particular editor or agent skill.
