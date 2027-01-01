# Set up AnySwarm from source

[中文](SETUP.zh.md)

For an approved 0.8.0 archive see [installation and migration](docs/en/latest.md). Program builds on main once shared version 0.7.0 with the old npm Runtime. Verify commit and digest, drain old Runs with their original deployment and keep separate state.

For coding agents, explain any system changes and model costs. Reuse authorization for the same action and scope. Obtain approval for additional system changes or model spending. The following check uses no model, credentials, containers or global installs.

## 1. Build the local CLI

In a fresh checkout, use a POSIX shell, Git, npm and Node.js 22.19 or newer. CI uses Node.js 24. Run these commands from the repository root. Save the commit ID with the results.

```sh
git rev-parse HEAD
node --version
npm --version
npm ci --ignore-scripts
npm run build
node dist/scripts/anyswarm.js --help
```

## 2. Run and verify a Program

```sh
work=$(mktemp -d)
node dist/scripts/anyswarm.js run ./dist/examples/swarm-program/cli.js --input '"draft"' --record "$work/review.json"
node dist/scripts/anyswarm.js inspect "$work/review.json"
node dist/scripts/anyswarm.js verify "$work/review.json"
```

The [example](examples/swarm-program/cli.ts) wakes three readers on one change. At most two execute at once. After all three submit, a shared Medium emits the change that ends the Run.

Check that all commands exit successfully. In the `inspect` output, expect `usage.activations` of `3`, `outcome` of `completed`, `execution` of `stopped` and `resources` of `released`. The offline `verify` command should report `verdict` of `consistent`. A nonzero exit or an `inconclusive` verdict requires investigation. Use a fresh record path for each attempt. The CLI refuses to overwrite a file.

## 3. Adapt the example

Read the [Program guide](docs/en/swarm-program.md). The CLI imports a trusted ESM module with a default Program and named `options` and `limits` exports. Pass JSON with `--input` and reserve stdout for the CLI report. Keep credentials out of arguments. Store Run records privately.

The supervised process and Codex adapters additionally require Linux with procfs, pidfds and a compatible `/usr/bin/python3`. They run trusted commands with host access. Review the [trust model](SECURITY.md) before enabling them. A live model run requires an authorized provider, task and budget.

The separate [controlled macOS route](docs/en/live-swarm.md) requires the signed standalone Codex client and permits bounded text tools without a shell.
