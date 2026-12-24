# Lead-Worker Harness

A Lead assigns work through a local SQLite Board and integrates Workers' Git
output. Every member has a separate Sandbox, Session and scoped Git identity.
The example owns its coordination Services and per-run identities; you supply
the Gitea facility and the common OpenSandbox/model infrastructure.

## Prepare and configure

Configure the
common `ANYSWARM_MODEL_URL`, `ANYSWARM_MODEL_TOKEN`, `ANYSWARM_MODEL_PROVIDER`,
`ANYSWARM_MODEL_ID` and optional `ANYSWARM_EXECUTOR`. Pi is the default executor;
Codex requires an explicit model ID. Scoped `ANYSWARM_LEAD_WORKER_MODEL_*` and
`ANYSWARM_LEAD_WORKER_EXECUTOR` variables remain fallbacks.

Supply these example dependencies:

| Setting | Purpose |
| --- | --- |
| `ANYSWARM_LEAD_WORKER_GITEA_ORIGIN` | Gitea origin reachable from the host and Agent network. |
| `ANYSWARM_LEAD_WORKER_GITEA_OWNER` | Owner of the retained per-run repository. |
| `ANYSWARM_LEAD_WORKER_GITEA_ADMIN_TOKEN` | Host credential permitted to create scoped accounts and repositories. |
| `ANYSWARM_LEAD_WORKER_TEAM` | Optional `static` (default) or `dynamic` project team. |
| `ANYSWARM_LEAD_WORKER_CHECKING_IMAGE` | Immutable local Docker image ID for dynamic checking; falls back to the selected Worker image. |

The Git Profiles require an enforced endpoint allowlist. Use an OpenSandbox
deployment configured for `dns+nft` and allow the Gitea origin in the platform's
network policy. The example bounds exports at 64 MiB. For a physical disk or
inode quota, use a deployment with that storage policy. See the
[OpenSandbox deployment requirements](../../docs/architecture/16-pi-opensandbox-backend.md).
The default team has one Lead and two Workers, a 120-second work window and a
separate 30-second close wait. `--config` can supply other supported settings.

Check the Gitea origin at `/api/v1/version` before running. In dynamic mode the
example starts and probes its checker containers, then removes those it owns on
confirmed close. Keep shared Gitea data on the persistent storage managed by
your Gitea deployment.

## Run a project

Use Node.js 22.19 or newer on Linux. Follow [SDK preparation](../README.md#run-an-example-from-its-directory)
for Sandbox and model configuration. In an empty directory outside the checkout,
install the candidate archive built from this checkout and copy its matching
sources. Set `ANYSWARM_SDK_ARCHIVE` to that archive's absolute path. Released
packages retain their own bundled documentation and source layout.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
npm install --save-dev typescript @types/node
sdk=node_modules/@anyswarm/core
cp -R "$sdk"/use-cases/lead-worker demo
cd demo
npm run check
npm run build
npm run start -- --cwd /absolute/path/to/project \
  --prompt 'Delegate implementation and verify the integrated result'
```

With the CLI installed, the equivalent entry is:

```sh
cd my-project
anyswarm --harness lead-worker --prompt 'Implement the requested change and verify it'
```

The directory seeds the team repository and member files; the prompt is the
Lead's goal. This path creates its own run ID and needs no workload file.
Dynamic project mode lets the Lead create a checking Service/Profile and change
member grants through the same Board and Git project. It requires local Docker
for the example-owned checker containers; default `anyswarm setup` does not deploy
Gitea or those application services.

Read the final report for business, export and cleanup status. A failed export
or uncertain stop can retain a Sandbox and dependent identities for
reconciliation. The shared repository and Board remain available for inspection.
Project correctness needs independent evaluation of the delivered files.

See the [mechanism guide](../../docs/en/harnesses/lead-worker.md),
[implementation manual](../../docs/architecture/20-lead-worker-harness.md) and
[reviewed dynamic-team requirements](https://github.com/AnySwarm/anyswarm/blob/c79f36d101bbe09d4264bd3ab4ccb129f7731945/docs/designs/dynamic-lead-worker.md).

## Fixed-team verification

The staged text report and dynamic Orders workload have dedicated launchers,
fixtures and verification at [Lead–Worker Orders](../../benchmarks/lead-worker-orders/README.md).

## Host assembly

Open [`harness/index.ts`](harness/index.ts) for Service registration, role permissions and the main scheduling and cleanup flow. [`project-config.ts`](project-config.ts) resolves the Worker image once for the selected executor and shares it across Profiles. [`services/board.ts`](services/board.ts) owns the Service adapter. Board and Gitea definitions are registered as `board` and `gitea`. Dynamic mode also registers `manage` and `team` before Runtime creation. The role Profiles choose CLI mode and declare their Board/Gitea grants.
