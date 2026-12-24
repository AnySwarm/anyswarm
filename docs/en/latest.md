---
title: Releases
description: Install the current AnySwarm SDK and CLI and find release notes.
section: RELEASES
order: 15
---

## v0.7.0

v0.7.0 introduced local Codex and Pi peers. See the current [local execution reference](reference/cli.md#freeswarm-from-an-existing-session). Start with local Codex or select Pi, add peers and broadcast updates, then try a separate worktree. See the [changelog](changelog.md#v070).

```sh
npm install -g @anyswarm/core@0.7.0
anyswarm --version
```

Use the CLI directly for current local workflows. For the SDK, run `npm install @anyswarm/core@0.7.0` in your project. Existing Harnesses require no migration. Local peers can edit your checkout and use model quota.

## v0.6.1

This patch release adds the Trace Viewer Canvas 2D density view and universal Services Sankey tab, raises the local Worker Docker build timeout to 30 minutes, and includes the restructured bilingual documentation and Coding Agent setup runbooks. See the [v0.6.1 changelog](changelog.md#v061). Install it with npm:

```sh
npm install -g @anyswarm/core@0.6.1
anyswarm --version
```

In your project directory, install the SDK:

```sh
npm install @anyswarm/core@0.6.1
```

## v0.6.0

This distribution includes editable Harness exports, live and saved Trace improvements, and Node 26 TypeScript support. See the [v0.6.0 changelog](changelog.md#v060). When the version is available in the public registry, install it with npm:

```sh
npm install -g @anyswarm/core@0.6.0
anyswarm --version
```

In your project directory, install the SDK:

```sh
npm install @anyswarm/core@0.6.0
```

For a prepublication candidate, follow the [source installation instructions](quickstart.md#build-and-install-from-source-main).

## v0.5.2

v0.5.2 makes npm the installation and upgrade path. Running `anyswarm` without arguments prints Quickstart. One-shot Harness runs show progress and a browser Trace command. See the [v0.5.2 changelog](changelog.md#v052) for migration instructions.

Install the CLI globally with npm and check the installed version.

```sh
npm install -g @anyswarm/core@0.5.2
anyswarm --version
```

The [v0.5.2 GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.5.2) also includes the npm archive.

To add the SDK as a dependency, run this command in your project.

```sh
npm install @anyswarm/core@0.5.2
```

See [Install the SDK](reference/api.md#install-the-sdk) for SDK imports and the project-local CLI.

## v0.5.1

See the [v0.5.1 changelog](changelog.md#v051) for the previous CLI and platform support.

## v0.5.0

v0.5.0 was the first supported release of `@anyswarm/core`. See the [v0.5.0 changelog](changelog.md#v050) for that release.

Earlier releases used different npm package names. Their source and release artifacts are in the [GitHub release history](https://github.com/AnySwarm/anyswarm/releases).
