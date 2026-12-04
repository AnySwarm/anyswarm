---
title: Quickstart
description: Prepare the shared Runtime, then use Subagents to inspect a real repository and export an engineering handoff report.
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

Linux rootless Docker needs Engine 29.5 or newer for the host-network port used by managed OpenSandbox. An existing endpoint is also supported. [Docker rootless networking](https://docs.docker.com/engine/security/rootless/troubleshoot/#--nethost-doesnt-listen-ports-on-the-host-network-namespace)

If the Docker socket denies access, an administrator can run `sudo usermod -aG docker alice`, replacing `alice` with the account that runs AnySwarm. Sign in again as that account and run `id` and `docker info`. The [`docker` group grants root-equivalent access](https://docs.docker.com/engine/install/linux-postinstall/).

### Docker on macOS

**Before running local setup:** install [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/), open Docker, and wait for the engine to start. If you already use another local Linux container engine such as [OrbStack](https://orbstack.dev/download), start it instead. The `docker` CLI alone (for example, `brew install docker`) is not enough. AnySwarm installs its npm dependencies, but neither the npm command nor `anyswarm setup` installs or starts Docker Desktop for you.

Check that the running engine is selected in the terminal where you will run AnySwarm:

```bash
docker context ls
docker context show
docker info --format '{{.OSType}}/{{.Architecture}}'
```

If the wrong context is selected, run `docker context use <local-context>` and check whether `DOCKER_CONTEXT` or `DOCKER_HOST` overrides it. The expected daemon is Linux ARM64 on Apple Silicon, or Linux x86-64 on Intel; setup does not use emulation. If a separately installed Docker client reports `docker-credential-desktop` not found, put Docker Desktop's CLI tools on PATH in its settings, or add `/Applications/Docker.app/Contents/Resources/bin` to PATH.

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

For a source-only tutorial or an unmerged change, check out its reviewed branch or commit before packaging; the default `main` checkout contains only merged work. The candidate can share its package version with the release. Record the source commit and the tarball SHA-256 to identify it. Keep the candidate tarball if you want to install the same SDK in an [independent example project](../../examples/README.md).

### Update the CLI

Use the same npm prefix for both channels. `anyswarm update` prints the stable update command. To stay on the preview channel, explicitly install `@anyswarm/core@next` again.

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

Setup allows up to 30 minutes for the local Docker build. If it times out, rerun `anyswarm setup` to reuse any completed layers in Docker's build cache.

## 3. Prepare an engineering handoff for your repository

Use AnySwarm 0.6.0 or a [matching source build](#build-and-install-from-source-main) to export the same settings used for the [recorded p-limit run](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753). The command uses a small, pinned public repository. Once you have tried it, replace the input path with a focused directory in your own project.

Set your streaming model endpoint and credentials before running. The example below uses OpenAI Responses. The recorded VM Run used GPT-6.1 Sol through its configured Responses provider. See the [CLI Reference](reference/cli.md) for protocol and executor options.

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
git -C ./handoff-input checkout --detach a8a6fbec4e0e866d6d779b10889bb4f5567e70eb
anyswarm eject subagents --dir ./handoff
(
  cd ./handoff
  npm install
  npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
    --prompt 'Prepare an engineering handoff for this repository. Assign two different children: ask one to find its public entry points, exported types and how to run the repository checks, and ask the other to identify scheduling flow, core state and test coverage. Have both return independent concrete findings to Root with file paths and line numbers. Wait for both; cross-check their citations. Write a useful report.md with the architecture, verified commands, risks and open questions. Only create report.md; do not modify source, install dependencies or claim to have run checks you only read about.' \
    --output-dir ../runs
)
```

The handoff configuration allows 360 seconds of work, 70 seconds per model request and 60 seconds for cleanup. It sets room for Root and two immediate children and requires one `report.md` of up to 1 MiB. These are limits. Running time depends on the model, environment and input. The generic built-in Harness keeps its own shorter defaults. The host captures a snapshot, each Agent works in a private copy, and the result is exported under `./runs`. Follow the printed artifact path to the report.

## 4. Inspect the report and the work behind it

```bash
anyswarm trace --root ./runs --port 8787
```

Open the printed local URL. For a remote host, use SSH forwarding, for example `ssh -N -L 8787:127.0.0.1:8787 user@host`, then open `http://127.0.0.1:8787` locally.

For the same Run, check:

- **Work:** Root created the requested children, they inspected different parts of the repository, and Root received their findings. The timeline shows whether their work actually overlapped.
- **Report:** find `report.md` through the final artifact paths or **Files & results**. Check cited paths and line ranges against the captured files. Commands that were only found in documentation must be distinguished from commands actually executed.
- **Status:** read business outcome, artifact export and cleanup separately. A completed Agent turn is not an independent check of report quality. Generic Subagents reports `acceptance.status: "not-run"`; the conclusions still need review. Missing files, incomplete export or pending cleanup require attention even when a final answer exists.

Open the [recorded p-limit handoff](./trace-viewer.md) to inspect how Root and two children worked on a public repository and to read their exported `report.md`. The replay needs no installation or credentials.

## Next steps

- [Choose an example](harnesses/index.md) — applications, collaboration references and advanced integrations in three tiers.
- [First SDK Harness](first-harness.md) → [Parallel Swarm](build-your-harness.md) — learn the Service handoff, byte checks, parallel review and synthesis.
- [AutoResearch](autoresearch.md) — understand the current research application and its evaluator requirements.
