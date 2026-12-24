# TaskPool Harness

## Run the project example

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
cp -R "$sdk"/use-cases/taskpool demo
cd demo
npm run check
npm run build
npm run start -- --cwd /absolute/path/to/project \
  --prompt 'Implement the requested change and verify it'
```

TaskPool creates the Mission and its Workspace in the run directory. The prompt
becomes the Mission goal. Agents discover work from a read-only tree and receive
the selected Workspace revision when they take a Task. The final
`project-run.json` points to the TaskPool report and any artifacts. Check the
report for publication, retained Workspace state and cleanup receipts.

Configure `ANYSWARM_MODEL_URL` (or `ANYSWARM_TASKPOOL_MODEL_URL`), or supply a config module with `image`, `sandbox`, `models` and optional `connection` and `executor`. The default pool places two Agents within a 120-second work window, with 30 seconds for close. Use `capacity`, `workTimeoutMs` and `closeTimeoutMs` in the configuration to change these limits.

See the [mechanism guide](../../docs/en/harnesses/taskpool.md) for Task leases and Workspace publication.

## Owned services and deployment

The project entry creates Task and Context SQLite stores, the Mission Workspace
and per-Agent working directories under its run output. It registers the
example's coordination Services with the Runtime. You do not need to start the
[standalone Task/Context/Judge/Catalog Compose recipe](deploy/service-hosts/README.md) for this path.

Optional Mathlib search and Lean checking are explicit domain integrations;
configure them only for workloads that need them. Their dependencies are not
requirements of the ordinary project command. The older standalone service-host
recipe has documented readiness/coordination limits and is not the default
TaskPool deployment.

The common `ANYSWARM_MODEL_*`, `ANYSWARM_EXECUTOR` and Sandbox environment settings take
precedence over scoped TaskPool settings. The default Worker image is resolved
for the executor; an explicit `ANYSWARM_TASKPOOL_IMAGE` is optional.

## Host assembly

Open [`harness/harness.ts`](harness/harness.ts) for Service registration, role permissions and the main scheduling and cleanup flow. [`config.ts`](config.ts) resolves the Worker image once for the selected executor and shares it across Profiles. [`services/workspace/publication-services.ts`](services/workspace/publication-services.ts) owns the Service adapter. The Host explicitly registers `task`, `workspace`, `context` and optional `judge`, `mission` and `mathlib-search`. The researcher Profile declares the operations enabled by its coordination policy in CLI mode.
