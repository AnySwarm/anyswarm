---
title: Quickstart
description: Prepare Linux prerequisites, install AnySwarm, initialize OpenSandbox and the Worker image, and run a first Sandbox and file-reading check.
section: GET STARTED
order: 1
---

To write an application with an installed SDK archive, follow [Build your first SDK Harness](first-harness.md).

AnySwarm ships its CLI and TypeScript SDK in one package and runs Agents inside [OpenSandbox](sandbox.md) containers. You can run OpenSandbox locally with Docker Engine or connect to an existing OpenSandbox service.

This guide applies to v0.4.0. If you have v0.3.0 installed, [follow the upgrade steps](latest.md#migrate-from-v030) before installing AnySwarm. The [published v0.2.0 release](latest.md#install-v020) uses a different host setup and Worker protocol.

## Prerequisites

| Dependency | Requirement | Verify |
| --- | --- | --- |
| **Linux** | Controller host (e.g., Ubuntu / Debian) | `uname -s` |
| **Node.js** | `>= 22.19` (install LTS from [nodejs.org](https://nodejs.org/en/download); Ubuntu 24.04 and Debian 13 repos ship older versions) | `node --version` |
| **npm** | Install with Node.js | `npm --version` |
| **Git** | Required for the source checkout and project capture | `git --version` |
| **curl** | Required to download the installer | `curl --version` |
| **Docker Engine** | Required for local OpenSandbox only; skip when using an existing service ([install guide](https://docs.docker.com/engine/install/)) | `docker info` |

On Ubuntu or Debian with local Docker, install the system dependencies and start Docker:

```bash
sudo apt-get update && sudo apt-get install -y docker.io git curl ca-certificates
sudo systemctl enable --now docker.service
```

For an existing OpenSandbox service, install only `git curl ca-certificates` and skip the Docker service and group steps.

If the Docker socket denies access, an administrator can run `sudo usermod -aG docker alice`, replacing `alice` with the account that runs AnySwarm. Sign in again as that account and run `id` and `docker info`. The [`docker` group grants root-equivalent access](https://docs.docker.com/engine/install/linux-postinstall/).

## 1. Install AnySwarm

### Install a published release

```bash
curl -fsSL https://luna-shi.github.io/anyswarm/install.sh | sh
```

This command installs the latest GitHub Release and reports the version, CLI path, package root, and archive source. Before the first AnySwarm release is published, use the source build below. Apply the printed PATH command if needed, then run `anyswarm --version`. For the pinned v0.4.0 download and checksum, see the [release guide](latest.md#install-or-upgrade).

### Build and install from source (`main`)

Run these commands from the repository root. `npm ci` installs dependencies, `npm pack` compiles and packages the tarball, and `npm install -g` installs the `anyswarm` binary into `$HOME/.local/bin`:

```bash
git clone https://github.com/LuNa-shi/anyswarm.git && cd anyswarm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
npm install -g --prefix "$HOME/.local" --ignore-scripts "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

The candidate can share its package version with the release. Record the source commit and the tarball SHA-256 to identify it. Keep the candidate tarball if you want to install the same SDK in an [independent example project](../../examples/README.md).

## 2. Prepare OpenSandbox and the Worker

```bash
anyswarm setup
```

With a saved or configured endpoint, setup verifies and reuses that connection. Otherwise it prepares a local service on `127.0.0.1:8080`. Local setup pulls pinned Server, Execd and Egress 1.2.1 images, prepares a compatible Worker, and runs a bounded smoke check of Service calls, model traffic, files, export and deletion using a controlled model response. Wait for `"ok": true` and `"infrastructure": "ready"` for that local probe.

Local setup reuses a compatible built-in Worker from the local Docker cache. If the default image is missing or incompatible, setup builds it from the recipe inside the installed package. The Worker must support `anyswarm-core-v2` and the selected executor version. Builds require access to the Node base image, Debian repositories and npm. Setup pulls a missing image you explicitly select with `ANYSWARM_WORKER_IMAGE` and checks its compatibility.

### Connect to an existing OpenSandbox

```bash
export OPEN_SANDBOX_API_KEY='<operator-provided-key>'
anyswarm setup --mode existing --endpoint https://sandbox.example.net \
  --public-url https://runtime.example.net/anyswarm
anyswarm doctor --smoke
```

Existing setup verifies authentication and saves the endpoint, key and callback in owner-only user configuration. The remote Controller needs Node and network access. Its operator prepares a matching Worker image on the service. `doctor` performs a read-only configuration and Lifecycle check. `doctor --smoke` allocates a temporary Sandbox and verifies Controller-to-Worker and Sandbox-to-Runtime traffic before confirming export and deletion. An unavailable saved remote connection produces an error for that connection.

`connection.publicUrl` is one callback address for Bridge and model requests. A reverse proxy should forward that path prefix to the Runtime's `bindHost` and fixed `bindPort`. Local setup discovers its reachable host and available port. Details and legacy configuration migration are in [Sandboxes](sandbox.md) and [Host Gateway](gateway.md).

### Diagnose image availability

Setup prints the image it is preparing and reports elapsed time while a phase is running. For an explicit Worker image, it distinguishes a missing manifest, denied registry access and network errors when Docker identifies those causes. Correct the image reference or registry access and rerun setup. You can also transfer a compatible image with `docker save` and `docker load`, then set `ANYSWARM_WORKER_IMAGE` to its local reference.

For built-in Workers, rerun `anyswarm setup --mode local` after fixing access to build dependencies. Setup locates the packaged Dockerfile from any working directory.

## 3. Run a Sandbox and file-reading check

The setup smoke uses a controlled model response. This example uses your actual upstream and runs one Agent. The [browser replay](https://luna-shi.github.io/anyswarm/trace-demo/) is available without a model credential.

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
