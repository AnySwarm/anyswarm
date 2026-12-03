---
title: Quickstart
description: Prepare Linux or macOS prerequisites, install AnySwarm, initialize OpenSandbox and the Worker image, and run a first Sandbox and file-reading check.
section: GET STARTED
order: 1
---

To build an application with the TypeScript SDK, follow [Build your first SDK Harness](first-harness.md).

AnySwarm ships its CLI and TypeScript SDK in one package and runs Agents inside [OpenSandbox](sandbox.md) containers. This guide runs OpenSandbox and Workers on your machine using Docker.

On GitHub's `main` branch and in the site's **Next** channel, this guide follows
current development. Use the [stable Quickstart](https://anyswarm.github.io/anyswarm/docs/quickstart/)
for the supported published package. The stable site's version label identifies
its package; Next documentation can be ahead of the last npm preview.

## Prerequisites

| Dependency | Requirement | Verify |
| --- | --- | --- |
| **Linux or macOS** | Controller host (e.g., Ubuntu, Debian, or macOS with Docker Desktop) | `uname -s` |
| **Node.js** | `>= 22.19`; Node.js 24 is recommended (install LTS from [nodejs.org](https://nodejs.org/en/download); Ubuntu 24.04 and Debian 13 repos ship older versions) | `node --version` |
| **npm** | Install with Node.js | `npm --version` |
| **Git** | Required for the source checkout and project capture | `git --version` |
| **Docker Engine** | A running local Linux container engine ([install guide](https://docs.docker.com/engine/install/)) | `docker info` |

On Ubuntu or Debian with local Docker, install the system dependencies and start Docker:

```bash
sudo apt-get update && sudo apt-get install -y docker.io git ca-certificates
sudo systemctl enable --now docker.service
```

If the Docker socket denies access, an administrator can run `sudo usermod -aG docker alice`, replacing `alice` with the account that runs AnySwarm. Sign in again as that account and run `id` and `docker info`. The [`docker` group grants root-equivalent access](https://docs.docker.com/engine/install/linux-postinstall/).

### Docker on macOS

**Before running local setup:** install [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/), open Docker, and wait for the engine to start. If you already use another local Linux container engine such as [OrbStack](https://orbstack.dev/download), start it instead. The `docker` CLI alone (for example, `brew install docker`) is not enough. AnySwarm installs its npm dependencies, but neither the npm command nor `anyswarm setup` installs or starts Docker Desktop for you.

Check that the running engine is selected in the terminal where you will run AnySwarm:

```bash
docker context ls
docker context show
docker info --format '{{.OSType}}/{{.Architecture}}'
```

If the wrong context is selected, run `docker context use <local-context>` and check whether `DOCKER_CONTEXT` or `DOCKER_HOST` overrides it. The expected daemon is Linux ARM64 on Apple Silicon, or Linux x86-64 on Intel; setup does not use emulation. If a separately installed Docker client reports `docker-credential-desktop` not found, put Docker Desktop's CLI tools on PATH in its settings, or add `/Applications/Docker.app/Contents/Resources/bin` to PATH. Use Node.js 24 LTS for TypeScript author commands; Node.js 26 removed the transform mode they currently use.

The v0.5.1 release supports native macOS setup with a supported backend. The controlled-model macOS checks for [#339](https://github.com/AnySwarm/anyswarm/issues/339) use Apple Silicon and Docker Desktop, with npm Pi 1.3.0 and 1.7.0 and standalone Codex 0.173.0. Intel and other container engines need separate verification.

## 1. Install AnySwarm

### Install a published release

Install the CLI with Node.js 22.19 or newer and npm. The command is the same on Linux and macOS. Docker is needed when you run setup.

```bash
npm install -g @anyswarm/core
anyswarm --version
```

The `-g` flag installs the command into npm's global bin directory. If your shell cannot find it, check that `$(npm prefix -g)/bin` is on your PATH and that your shell is using the Node.js installation you used to install the CLI.

If you are writing a Harness in TypeScript, follow [Install the SDK](reference/api.md#install-the-sdk) to add it as a project dependency.

### Opt into a published preview (`next`)

Use this channel only when you want to test unreleased changes:

```bash
npm install -g @anyswarm/core@next
anyswarm --version
```

Record the resolved prerelease version when reporting a problem. For a project
SDK, use `npm install --save-exact @anyswarm/core@next` and keep the lockfile.
The Next website follows `main`, so use the installed package's examples and
bundled docs when its source differs from the current page. Return to stable
with `npm install -g @anyswarm/core@latest` using the same npm prefix. Preview
publication is deliberate; a change on `main` may not yet be available on `next`.

### Build and install from source (`main`)

Run these commands from the repository root. `npm run pack:release` builds the distribution archive. The last command installs the archive into the selected npm prefix.

```bash
git clone https://github.com/AnySwarm/anyswarm.git && cd anyswarm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm run pack:release -- "$pack_dir"
npm install -g --prefix "$HOME/.local" "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

The candidate can share its package version with the release. Record the source commit and the tarball SHA-256 to identify it. Keep the candidate tarball if you want to install the same SDK in an [independent example project](../../examples/README.md).

### Update the CLI

Run `npm install -g @anyswarm/core@latest` to update or `npm uninstall -g @anyswarm/core` to uninstall. Use the same Node.js installation and npm prefix. If npm reports `EACCES`, switch to a user-owned Node installation or install to a writable prefix, for example `npm install -g --prefix "$HOME/.local" @anyswarm/core`. Add `$HOME/.local/bin` to PATH and reuse that prefix for updates and removal.

If you used the old shell installer for v0.5.0 or v0.5.1, check the `anyswarm`, `anys`, and `swarm` links in `$(npm prefix -g)/bin`. Clear only links that point into the old AnySwarm installation under `lib/anyswarm/current`, then install with npm. AnySwarm configuration lives outside the CLI installation.

To update a project's SDK, use its package manager in the project directory.

## 2. Prepare OpenSandbox and the Worker

Run setup on the machine where you want OpenSandbox and the Worker to run.

```bash
anyswarm setup
```

Setup detects the OS and Node version, checks the local Docker engine, and looks for your saved settings or an installed Pi or Codex backend. If a prerequisite is missing, follow the reported commands and rerun setup. Use `anyswarm doctor` for a read-only check of the same local prerequisites and Lifecycle connection.

If you need a backend, install Pi with `npm install -g @earendil-works/pi-coding-agent` or Codex with `npm install -g @openai/codex`. On macOS, setup also accepts standalone Codex when the same release is available for Linux from npm. Setup selects the only compatible backend when it finds one. When both are compatible, terminal setup can ask you to choose. In automation, use `anyswarm setup --backend pi` or `anyswarm setup --backend codex`.

Bare setup reuses the saved executable path. To choose a different installation, supply `--backend pi --backend-path /absolute/path/to/bin/pi` or the corresponding Codex options. To require an installed version, add `--backend-version 1.7.0` (substitute the version you intend to use). A saved version pin rejects an executable that later reports a different version. Repeat explicit backend selection without a pin to follow upgrades to that installation.

On macOS, setup prepares the same release's Linux package inside a native Docker container. It verifies the Worker version and runs the executor startup and controlled protocol smoke before saving the connection. Without a saved selection, an interactive terminal prompts when both backends are installed. Use `--backend` in automation when both are present.

For a new local configuration, setup defaults to `127.0.0.1:8080`, builds a Worker from the selected installation and SDK package, and pulls the pinned upstream OpenSandbox 1.2.1 components. It saves the managed connection after a controlled smoke verifies Worker, Bridge, Gateway, files, export and deletion. Expect `"ok": true` and `"infrastructure": "ready"`. Repeating setup restores a stopped managed service and reruns the smoke. Test with `ANYSWARM_CONFIG_DIR=/path/to/private-directory` and a free loopback port if needed.

Setup builds AnySwarm Workers locally. A matching Docker image is reused by content identity. Base image, apt and npm dependencies can require Internet access. Model routes and credentials still come from your explicit AnySwarm environment or project configuration. The controlled setup smoke does not verify those model credentials. Use `anyswarm doctor --smoke` to repeat the controlled probe.

The local service runs on the same machine as the CLI. To use a service you operate, see [Connect an existing OpenSandbox service](sandbox.md).

### Diagnose image availability

Setup prints the image it is preparing and reports elapsed time while a phase is running. For an explicit Worker image, it distinguishes a missing manifest, denied registry access and network errors when Docker identifies those causes. Correct the image reference or registry access and rerun setup. You can also transfer a compatible image with `docker save` and `docker load`, then set `ANYSWARM_WORKER_IMAGE` to its local reference.

For a local Worker, read the reported build phase and retry after fixing its prerequisite. Setup reports the SDK version and content, the selected executable and its identity, the Worker image ID, and whether it built or reused the image.

## 3. Run a Sandbox and file-reading check

The setup smoke uses a controlled model response. This example uses your actual upstream and runs one Agent. The [browser replay](https://anyswarm.github.io/anyswarm/trace-demo/) is available without a model credential.

Export any streaming OpenAI Responses-compatible endpoint and API key (OpenAI shown below), then run the built-in `subagents` Harness in a fresh directory:

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

mkdir -p anyswarm-first-example && cd anyswarm-first-example
printf '# Hello from AnySwarm\n' > README.md
anyswarm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
```

Expect exit code 0, `outcome: "completed"`, the heading `# Hello from AnySwarm` in the business output, and `cleanup.status: "complete"`. Trace Viewer can show the `read` tool result.

See the [CLI Reference](reference/cli.md) for other model providers and executor options (such as Codex).

## 4. Inspect the run in Trace Viewer

```bash
anyswarm trace --root ./runs --port 8787 --open
```

From your local machine, reuse the SSH destination and options you used to sign in. For example, if you connect with `ssh -p 2222 dev@vm-host`, use `ssh -p 2222 -N -L 8787:127.0.0.1:8787 dev@vm-host`, then open `http://127.0.0.1:8787`. In **Files & results**, check the business result and cleanup status for the same Run.

Use the same model to [verify parent-child delegation](harnesses/subagents.md#verify-parent-child-delegation) in Trace Viewer. The [two-Agent SDK Harness](first-harness.md) also checks a Service handoff and a delivery file that reflects your terminal reply.

## Next steps

- [Core Concepts](concepts.md) — understand the six building blocks in two minutes.
- [Choose a Harness](harnesses/index.md) — compare all five built-in multi-agent patterns.
- [Build a Swarm Harness](build-your-harness.md) — write your own coordination loop with the [TypeScript SDK](reference/api.md).
