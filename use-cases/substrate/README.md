# Substrate Harness

Substrate gives a fixed pool of peers a publication Service. Peers publish,
search and visit contributions while keeping separate Sessions and project
directories. The generic project mode creates no Task records and requires no
separate database container: the example owns its SQLite publication store.

## Configure and run a project

Prepare the common
OpenSandbox/Worker infrastructure and set `ANYSWARM_MODEL_URL`, `ANYSWARM_MODEL_TOKEN`,
`ANYSWARM_MODEL_PROVIDER` and `ANYSWARM_MODEL_ID`. Pi is the default executor; select
`ANYSWARM_EXECUTOR=codex` with an explicit model ID to use Codex.
`ANYSWARM_SUBSTRATE_MODEL_*` and `ANYSWARM_SUBSTRATE_EXECUTOR` remain scoped fallbacks.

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
cp -R "$sdk"/use-cases/substrate demo
cd demo
npm run check
npm run build
npm run start -- --cwd /absolute/path/to/project \
  --prompt 'Compare implementation approaches and cite peer contributions you use'
```

With the CLI installed, run `anyswarm --harness substrate --prompt '...'` in your
project. Each peer receives the captured files and uses the prompt as its
question. The host creates the run ID. No question/workload file is required.

The default is three peers, two rounds, a 120-second work window, a 30-second
per-turn wait and a separate 30-second close wait. The normal API isolation
policy is used; it does not promise a host-enforced disk/inode quota. Supply a
trusted module with `--config` to change limits, models, executor or provider.
Generic mode supports 3–8 peers and 2–32 rounds. It has no dynamic spawning or
interactive input during those rounds.

## Inspect and modify the mechanism

The final command record points to the saved run report, publication database,
Trace and private artifacts. Business execution, export, cleanup and report
saving are reported separately. Contributions and citations show information
flow; they do not establish correctness. Required export or uncertain execution
can leave resources pending. Review those receipts before treating a run as
fully closed.

The Harness module owns peer prompts, work order and stopping policy. Its
substrate Service owns publication permissions, ranking and persistence. See the
[mechanism guide](../../docs/en/harnesses/substrate.md) and
[implementation manual](../../docs/architecture/19-substrate-harness.md).

## Explicit fixture and benchmark entrypoints

`main.ts` remains the entry for fixed-question fixtures, saved-result inspection
for ordinary Substrate. `config.ts` is its fixed-question configuration and
requires `ANYSWARM_SUBSTRATE_RUN`; it is not the input to the normal project command.
From `use-cases/substrate` in the source checkout after building the root:

```sh
node ../../dist/scripts/anyswarm.js run ./main.ts --help
node ../../dist/scripts/anyswarm.js run ./main.ts ./config.ts
```

For an installed package, run its CLI from the consumer project and use the
matching source files in that package:

```sh
node_modules/.bin/anyswarm run node_modules/@anyswarm/core/use-cases/substrate/main.ts \
  node_modules/@anyswarm/core/use-cases/substrate/config.ts
```

Keep the shipped modules in their installed location because their relative
imports are part of the package. `--result <run-directory> --runtime-id <id>`
reads saved reports without loading model credentials.

The dedicated [FATE benchmark](../../benchmarks/fate/README.md) owns its Lean
checker, paper-oriented publication policy, scoring and pinned workload
configuration. Ordinary projects use the SQLite Service described above.

## Host assembly

Open [`harness/index.ts`](harness/index.ts) for Service registration, role permissions and the main scheduling and cleanup flow. [`project-config.ts`](project-config.ts) resolves the Worker image once for the selected executor and shares it across Profiles. [`services/substrate.ts`](services/substrate.ts) owns the Service adapter. The Host explicitly registers `substrate`. `substratePeerProfile` grants `publish`, `search` and `visit` in CLI mode. The Service module exports its definition and persistence/binding handles.
