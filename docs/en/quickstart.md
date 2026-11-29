---
title: Quickstart
description: Prepare Linux prerequisites, install murm, initialize OpenSandbox and the Worker image, and run your first multi-agent example.
section: GET STARTED
order: 1
---

`murm` ships its CLI and TypeScript SDK in one package and runs Agents inside [OpenSandbox](sandbox.md) sandboxes. You can run OpenSandbox locally with Docker Engine or connect to an existing OpenSandbox service.

## Prerequisites

| Dependency | Requirement | Verify |
| --- | --- | --- |
| **Linux** | Host machine running `murm` (e.g., Ubuntu / Debian) | `uname -s` |
| **Node.js & npm** | `>= 22.19` (install LTS from [nodejs.org](https://nodejs.org/en/download); Ubuntu 24.04 and Debian 13 repos ship older versions) | `node --version` |
| **Git & curl** | Required by the installer and workspace tools | `git --version` |
| **Docker Engine** | Required for local OpenSandbox only; skip when connecting to an existing service ([install guide](https://docs.docker.com/engine/install/)) | `docker info` |

On Ubuntu or Debian, install the system packages in one step (drop `docker.io` and `systemctl` if Docker is already installed or you are connecting to a remote service):

```bash
sudo apt-get update && sudo apt-get install -y docker.io git curl ca-certificates
sudo systemctl enable --now docker.service
```

> **Docker permissions:** run `docker info` as the user who will run `murm`. If access to the Docker socket is denied, have your host administrator grant access and sign in again after the group change ([the `docker` group grants root-equivalent access](https://docs.docker.com/engine/install/linux-postinstall/)).

## 1. Install murm

### Option A: Install the latest release

```bash
curl -fsSL https://luna-shi.github.io/murm/install.sh | sh
```

The installer writes to your npm global prefix when writable, or falls back to `$HOME/.local`. If it prints an `export PATH=...` command, run it in your current shell before invoking `murm` (verify with `murm --version`).

<details>
<summary>Install directly with npm, or maintain a legacy v0.2.0 host</summary>

Direct npm install of the latest release:

```bash
npm install -g --prefix "$HOME/.local" --ignore-scripts --allow-remote=root \
  https://github.com/LuNa-shi/murm/releases/latest/download/luna-shi-murm.tgz
export PATH="$HOME/.local/bin:$PATH"
```

If you are maintaining an older **v0.2.0** release host, follow the [v0.2.0 host setup guide](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/en/quickstart.md#1-prerequisites-execution-host) for its legacy Landlock ABI 5+, rootful Docker, and `sudo` prerequisites.

</details>

### Option B: Build and install from source (`main`)

Run these commands from the repository root (`npm ci` installs dependencies, `npm pack` compiles and packages the tarball, and `npm install -g` installs the `murm` binary into `$HOME/.local/bin`):

```bash
git clone https://github.com/LuNa-shi/murm.git && cd murm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
npm install -g --prefix "$HOME/.local" --ignore-scripts "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
```

Keep `$pack_dir/*.tgz` if you want to install the same local SDK build into a [standalone example project](../../examples/README.md).

## 2. Prepare OpenSandbox and the Worker

```bash
murm setup
```

`murm setup` initializes the sandbox backend and verifies the full pipeline automatically (allow a few minutes on a fresh host while images are pulled):

1. **Connects to or starts OpenSandbox**: Reuses and verifies a saved or configured endpoint; otherwise starts a local OpenSandbox 1.2.1 stack on `127.0.0.1:8080` (pulling pinned Server, Execd, and Egress images).
2. **Prepares a compatible Worker image**: Prefers published Worker images matching protocol `murm-core-v2`. If you are developing from source and modified Worker code, run `MURM_BUILD_WORKER=1 murm setup --mode local` to build from the bundled Dockerfile.
3. **Runs a keyless self-test**: Boots a temporary sandbox and verifies Service calls, mock model traffic, file sync, artifact export, and container cleanup (no model API key required).

Wait for `"ok": true` and `"infrastructure": "ready"`. Later, run `murm doctor` for a fast read-only check, or `murm doctor --smoke` to rerun the full sandbox probe.

<details>
<summary>Connect to an existing remote OpenSandbox service</summary>

Save the remote endpoint, operator API key, and Runtime callback URL into owner-only user config:

```bash
export OPEN_SANDBOX_API_KEY='<operator-provided-key>'
murm setup --mode existing \
  --endpoint https://sandbox.example.net \
  --public-url https://runtime.example.net/murm
murm doctor --smoke
```

- Your local host running `murm` only needs Node.js and network access; the remote OpenSandbox operator supplies the matching Worker image.
- `--public-url` (matching `connection.publicUrl` in the SDK) serves both Service Bridge and Model Gateway callbacks from one origin. If behind a reverse proxy, forward that path prefix to the Runtime listener (see [Sandboxes](sandbox.md) and [Host Gateway](gateway.md)).
- If a saved remote endpoint is unreachable, `murm` reports the error directly instead of silently falling back to local mode.

</details>

<details>
<summary>Troubleshoot image pulls or local Worker builds</summary>

- **Failed image pulls**: `murm setup` prints the exact failing image reference and retry command. Check Docker registry access, configure a daemon proxy, or ask your administrator to preload the pinned images.
- **Offline Worker transfer**: On a machine with registry access and matching CPU architecture, run `docker save -o worker.tar <image>`, transfer the archive, run `docker load -i worker.tar`, and export `MURM_WORKER_IMAGE=<image>`.
- **Manual local Worker build** (requires access to the Node base image, Debian packages, and npm):

```bash
docker build -f deploy/worker/Dockerfile -t murm-worker:local .
export MURM_WORKER_IMAGE=murm-worker:local
murm setup --mode local
```

</details>

## 3. Run your first example

Export any streaming OpenAI Responses-compatible endpoint and API key (OpenAI shown below), then run the built-in `subagents` Harness in a fresh directory:

```bash
export MURM_MODEL_URL='https://api.openai.com/v1/responses'
export MURM_MODEL_ID='gpt-5-mini'
export MURM_MODEL_TOKEN='<your-api-key>'

mkdir -p murm-first-example && cd murm-first-example
printf '# Hello from murm\n' > README.md
murm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
```

See the [CLI Reference](reference/cli.md) for other model providers, Chat Completions support, and executor options (such as Codex).

## 4. Inspect the run in Trace Viewer

```bash
murm trace --root ./runs --port 8787 --open
```

Over SSH, `murm trace` automatically prints a copy-pasteable `ssh -N -L` port-forwarding command (if you connect via an SSH alias, custom port, or jump host, reuse the same connection flags).

## Next steps

- [Core Concepts](concepts.md) — understand the six building blocks in two minutes.
- [Build Your First SDK Harness](first-harness.md) — write a two-Agent interactive handoff app with the TypeScript SDK.
- [Choose a Harness](harnesses/index.md) — compare all five built-in multi-agent patterns.
- [Build a Swarm Harness](build-your-harness.md) — build a parallel research and synthesis Swarm from scratch.
