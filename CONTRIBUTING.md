# Contributing to AnySwarm

Thank you for your interest in contributing to **AnySwarm**!

## Local development setup

Requires **Node.js 22.19+**. Deterministic development checks run without a model account or a running Sandbox. Native checks use an authenticated OpenSandbox deployment. Linux local setup uses Docker to prepare that deployment and the Worker image. A Controller using an existing deployment only needs Node.js and network access to the advertised endpoints. See [Quickstart](docs/en/quickstart.md) for the current source build and [release guide](docs/en/latest.md) for the released installation contract.

```bash
git clone https://github.com/AnySwarm/anyswarm.git
cd anyswarm
npm ci --ignore-scripts
npm run build
npm run typecheck
npm run docs:check
```

During local edits, run the test files that cover the change and its callers.

```bash
npm run test:focus -- test/core-thinking-levels.test.ts
```

Use `npm test` for a full local run. For test selection and the full CI-equivalent command with offline package cache seeding, see [the development workflow](docs/workflows/development.md).

## Documentation & architecture checks

- **Bilingual user docs**: English and Chinese guides live in `docs/en/` and `docs/zh/` and are rendered directly by the Astro site in `website/`. Keep routes, navigation (`website/src/lib/nav.ts`), and content synchronized across both locales.
- **Website preview**:
  ```bash
  cd website
  npm ci
  npm run dev
  ```
- **Architecture source map**: Whenever you add, move, or remove production files under `src/`, `scripts/`, `deploy/`, `website/`, or `.github/workflows/`, update `docs/architecture/source-map.json` and run:
  ```bash
  npm run docs:generate
  npm run docs:check
  ```

## Pull request guidelines

1. Keep pull requests focused and include regression tests for behavioral changes.
2. Run `git diff --check` to ensure clean whitespace.
3. Never commit API keys, bearer tokens, raw Run directories, or private prompts (keep local scratch runs in the ignored `experiments/` directory).
4. Update `CHANGELOG.md` and `docs/{en,zh}/changelog.md` for user-visible features or breaking changes.
