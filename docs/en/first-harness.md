---
title: Build Your First SDK Harness
description: Build and run a minimal two-Agent handoff Harness using @luna-shi/murm, with interactive terminal input, byte verification, and clean shutdown.
section: TUTORIALS
order: 9
---

In this tutorial, you will build and run a minimal, end-to-end **two-Agent interactive handoff Harness** using the `@luna-shi/murm` SDK:

1. A **publisher** Agent reads a release reference from its workspace, registers it with a shared `handoff` Service, and asks which channel to target.
2. You pick the release channel interactively in your terminal (for example, `beta-east`).
3. A **writer** Agent retrieves the same reference using its own Service permission and writes `delivery.txt`.
4. The host verifies the file bytes inside the sandbox and again after export, then archives and deletes every sandbox cleanly.

Before starting, complete the [Quickstart prerequisites](quickstart.md#prerequisites) (Linux, Node.js 22.19+, and Docker for local OpenSandbox or a remote OpenSandbox endpoint) and prepare a streaming, tool-capable model endpoint.

## 1. Install and initialize the environment

Install `murm` using [Quickstart](quickstart.md#1-install-murm) (if building from source, keep the generated `.tgz` path in `MURM_SDK_ARCHIVE` so the global CLI and your project share the exact same build), then run `murm setup`:

```bash
# If installing from a local source tarball:
# export MURM_SDK_ARCHIVE="/path/to/luna-shi-murm.tgz"
# npm install -g --prefix "$HOME/.local" --ignore-scripts "$MURM_SDK_ARCHIVE"
# export PATH="$HOME/.local/bin:$PATH"

murm --version
set -o pipefail
murm setup | tee setup.json
```

Wait for `"infrastructure": "ready"` and `"ok": true`. The `connection` section in `setup.json` records your OpenSandbox endpoint, Runtime callback URL, and Worker image tag; the example calls `resolveSandboxConnection()` to pick up those same settings and credentials automatically.

> **How traffic flows:** your host connects to OpenSandbox to start real Worker sandboxes, each Worker calls back to your host's Service Bridge and Model Gateway, and your **host** contacts the model endpoint configured below. During `murm setup`, the self-test uses a built-in mock response and spends zero model tokens. Later, run `murm doctor` for a read-only check or `murm doctor --smoke` to rerun the full sandbox probe.

## 2. Create the project and configure your model

Create a fresh directory, install `@luna-shi/murm` and TypeScript, and export your model endpoint, model ID, and API key (omit `MURM_MODEL_TOKEN` if your endpoint needs no auth; Pi workers also support `MURM_MODEL_PROTOCOL=chat-completions` for streaming `/v1/chat/completions` endpoints):

```bash
mkdir -p "$HOME/murm-first-harness" && cd "$HOME/murm-first-harness"
npm init -y
npm pkg set type=module
npm install --ignore-scripts "${MURM_SDK_ARCHIVE:-https://github.com/LuNa-shi/murm/releases/latest/download/luna-shi-murm.tgz}"
npm install --save-dev typescript @types/node

export MURM_MODEL_URL='https://api.openai.com/v1/responses'
export MURM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' MURM_MODEL_TOKEN && export MURM_MODEL_TOKEN && printf '\n'
```

## 3. Add the standard Harness and run it

Save these five files into your project directory:

- [harness.ts](../../examples/first-harness/harness.ts) — default-exports a standard `Harness` (`apiVersion: 1`, `id: 'first-harness'`, and `run(context)`).
- [session.ts](../../examples/first-harness/session.ts) — terminal client that reads your reply and submits it via `respond()`.
- [handoff.ts](../../examples/first-harness/handoff.ts) — registers the shared `handoff` Service (`publish` and `take`).
- [config.ts](../../examples/first-harness/config.ts) — resolves Sandbox and model settings for your environment.
- [tsconfig.json](../../examples/first-harness/tsconfig.json) — TypeScript build configuration.

### How the pieces work together

1. **Publish and ask**: the `publisher` Agent reads the unique reference from its sandbox and calls `handoff.publish` while `runInput()` waits for its turn to finish. The Harness verifies the authenticated publisher identity and forwards the question via `context.askUser()`.
2. **Retrieve and write**: once you reply, the `writer` Agent calls `handoff.take` with its own Service grant and writes your chosen channel into `delivery.txt`.
3. **Verify and clean up**: the Harness checks the file bytes inside the sandbox, requests a required artifact export, and re-verifies the exported bytes and SHA-256 on the host. `HarnessSession` manages question IDs, reply validation, event streaming, and the final run report.

Compile once, then run the exact same Harness definition in-process via the SDK, over JSONL RPC, or in one-shot foreground CLI mode:

```bash
./node_modules/.bin/tsc
mkdir -p input

# 1. In-process SDK (prompts interactively in your terminal, e.g., beta-east)
node dist/session.js ./input 'Prepare a release handoff.'

# 2. Out-of-process JSONL RPC (also prompts interactively)
node dist/session.js --rpc ./input 'Prepare a release handoff.'

# 3. One-shot foreground CLI (reads channel from env and prints final JSON)
MURM_FIRST_CHANNEL=beta-east murm --harness ./dist/harness.js --cwd ./input --prompt 'Prepare a release handoff.'
```

> **Tip:** keep your input files in a separate `./input` folder so `murm` does not capture `node_modules` or run output. Programmatic JSONL clients can also run the foreground CLI with `--interaction questions` and reply by `questionId`.

A successful run reports:
- `outcome: "completed"`
- `acceptance.status: "verified"`
- `export.status: "complete"`
- `cleanup.status: "complete"`

Inspect the exported `delivery.txt` path named in the acceptance receipt to confirm its `channel=` line and `SHA-256` digest; open `reportPath` for the full host report.

## 4. Diagnose and extend

### Inspecting Service schemas and retrying safely

Inside a sandbox, `swarm service invoke handoff publish --help` prints the authorized input schema, required fields, and schema-derived example calls. If a request fails with `SERVICE_INPUT_INVALID` and `request_outcome: not_executed`, it was blocked before reaching your adapter and caused no side effects:
- For an unknown outcome, query or retry with the **same `requestId` and payload**.
- When correcting a rejected payload, always use a **new `requestId`** (see [Services & Permissions](services.md)).

### Managing workspace files and context limits

- Keep all writes inside the writable Agent workspace; put temporary files in a workspace subdirectory and delete them before export (some images restrict `/tmp`).
- For large inputs, pass a concise summary plus specific files or line ranges. Set `MURM_CONTEXT_WINDOW` when you know your endpoint's real context limit, and inspect provider-reported token usage in Trace Viewer (unreported usage is recorded as `unknown`).

### Debugging runs with Trace Viewer

Run `murm trace --root ./runs` and open your Runtime ID to inspect the timeline visually, or grab the role, phase, error code, Agent ID, and request ID from the failure summary and search `evidence.jsonl` and `service-calls.jsonl` in that run directory. Remember that a settled turn does not prove business success — always verify exported artifacts independently, and inspect the close report before deleting a run directory if cleanup is `pending` or `unknown`.

### Using `runInput()` safely

The SDK's `runInput()` helper is designed for an idle Agent whose input is exclusively managed by your caller (distinct Agents can run concurrently). It subscribes to events before sending, verifies acceptance and `'completed'` settlement, and disposes its listener on completion, error, abort, or timeout.

Note that **aborting a local wait does not stop Worker execution inside the sandbox**. If admission or execution becomes uncertain, inspect `runtime.get()` and use `runtime.interrupt()` or `runtime.close()` (or explicitly reconcile the original request) before reusing that Agent (see [Runtime](runtime.md)).

<details>
<summary>Running the legacy v0.2.0 release example</summary>

If you are maintaining a host on the older **v0.2.0** release (which requires the [v0.2.0 host setup](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/en/quickstart.md#1-prerequisites-execution-host): Landlock ABI 5+, rootful Docker, and non-interactive `sudo`):

1. Download and verify `luna-shi-murm-0.2.0.tgz`, export `MURM_LEGACY_020=1`, `MURM_ADVERTISE_HOST`, and `MURM_WORKER_IMAGE=ghcr.io/luna-shi/murm-worker:0.2.0` (v0.2.0 predates `murm --version`, so verify installation via `npm ls -g --prefix "$HOME/.local" @luna-shi/murm --depth=0`).
2. Save the five v0.2.0 files: [main.ts](../../examples/first-harness/main.ts), [handoff.ts](../../examples/first-harness/handoff.ts), [turn.ts](../../examples/first-harness/turn.ts), [config.ts](../../examples/first-harness/config.ts), and [tsconfig.json](../../examples/first-harness/tsconfig.json).
3. Run `./node_modules/.bin/tsc && node dist/main.js`, enter a channel when prompted, and verify `delivery.txt`, its SHA-256 digest, `business.ok: true`, and `cleanup.status: "complete"`.

</details>

---

**Next:** scale up to parallel multi-agent coordination in **[Build a Swarm Harness](build-your-harness.md)**.
