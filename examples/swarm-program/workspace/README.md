# One project, four peers

From the repository root with Node 24, Git, npm and Python 3, run `npm ci` and `npm run build`. The [Program](index.ts) submits one identical goal to four peers, retires the first finisher and admits a fresh peer. It finishes after five settled turns. Completion does not establish a correct answer. Check the retained tree independently. No Board or file routing tool is required.

## Local or Docker

Use a new private absolute DATA_ROOT outside the source checkout. Set MODEL, EFFORT, BASE_URL and a scoped SESSION_KEY in the deployment environment. Supply PI_MODULE as the absolute path of the Pi 1.10.0 entry inside the selected environment. The model must support the Responses API. Starting the example uses your account.

For local use, install the optional client in a separate tools directory and point PI_MODULE to its entry. Commands run with your UID. Use trusted projects only.

```sh
npm install --prefix "$TOOLS" --ignore-scripts @earendil-works/pi-coding-agent@1.10.0
export PI_MODULE="$TOOLS/node_modules/@earendil-works/pi-coding-agent/dist/index.js"
node dist/examples/swarm-program/workspace/index.js local "$DATA_ROOT" "$GOAL"
```

For Docker use a local Linux daemon with its default Unix socket, no user namespace remapping, and a Host account with UID and GID 1000. The image must include Node, Python and the updated relay. This build sends only the compiled SDK and manifest to Docker. The optional client is needed for native turns. Omit the build argument for zero-model tests.

```sh
context=$(mktemp -d)
mkdir "$context/dist"
cp -R dist/src "$context/dist/"
cp package.json examples/swarm-program/workspace/Dockerfile "$context/"
docker build --build-arg INSTALL_PI=1 -t workspace-relay:local "$context"
export ENVIRONMENT_PROBE_IMAGE=$(docker image inspect workspace-relay:local -f '{{.Id}}')
export PI_MODULE=/opt/anyswarm-backends/node_modules/@earendil-works/pi-coding-agent/dist/index.js
npm run test:workspace:docker
node dist/examples/swarm-program/workspace/index.js docker "$DATA_ROOT" "$GOAL"
```

The Docker bridge is internal. Supply a scoped model endpoint reachable on that bridge. Host loopback is private to each container. Never bind the Docker socket, model configuration or your account directory. Keep credentials and Git administration out of the project.

## Retain and clean up

Save the printed ID. With PROJECT_ID unset a new empty project is created. To start with existing files, use the explicit seed list in the [deployment guide](../../../docs/en/agents.md#share-live-files-locally) with root set to DATA_ROOT/projects. Set PROJECT_ID to reopen it. Files live under DATA_ROOT/projects/PROJECT_ID/data. The Host can edit them with all peers gone. Overlapping writes can conflict. Private homes, sessions and processes do not survive retirement.

Check the Run report, reconcile unresolved allocations and inspect the exact containers and network recorded for this deployment. Preserve the lease registry for unresolved cleanup. After confirmed release and removal of the writer reservation, exclude new Runs, archive any desired files, then remove only that project's ID directory including its metadata. Delete the separate leases registry only after draining every Run that uses it. No checkout is reset or copied back.

## Reproduce the zero-model workload

Run `npm run eval:workspace:regression -- "$EMPTY_EVIDENCE_DIRECTORY"` with an existing empty directory and the image exported above. The script checks out the pinned AnySwarm workload separately and injects two labeled regressions. It verifies a failing control, the shared edits and a fresh build per deployment. It retains the isolated trees, manifests, Run records and build logs. Use ignored storage and keep it private. Run `npm run eval:workspace -- --members 1,4,16` for the separate cost measurements. Set WORKSPACE_EVIDENCE to choose an output parent.

## Interactive control candidate (#426)

The built-in live Program uses the same Workspace and Host contracts. From the approved installed candidate, `anyswarm swarm start --goal '...' --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4 --continue` launches peers, then the client can exit. Reconnect with `swarm list/inspect`, update the expected revision with `swarm send`, and close with an explicit request ID. [English guide](../../../docs/en/live-swarm.md) · [中文](../../../docs/zh/live-swarm.md).

Use the same entry point with a bounded goal for a build, a sourced research result, an optimization checked against a fixed baseline, or the T12 repair. In continued mode record reproducible checks, exit codes, remaining work and blockers in `SWARM-EVIDENCE.md`; the Program pauses after two unchanged rounds or failed/refused work. File changes are observed evidence, not a correctness verdict. No roles or candidate schema are imposed.

`ANYSWARM_WORKSPACE_EVIDENCE=<fresh ignored directory> ENVIRONMENT_PROBE_IMAGE=<reviewed relay image> node dist/scripts/swarm-workspace.js` exercises actual managed Docker control, two peers reading each other's files, a resumed private member, zero members, an owner edit, a fresh join and retained project/resource release. It is scripted and makes zero model calls. The ordinary `test:workspace:docker` and regression checker remain independent acceptance paths.

T13 may opt into **actual native protocol-only acceptance** with `WORKSPACE_NATIVE_CODEX=<real host Codex>` and `WORKSPACE_DOCKER_CODEX=/opt/anyswarm-backends/node_modules/.bin/codex`; build the relay with `--build-arg INSTALL_CODEX=1 --build-arg CODEX_VERSION=0.180.0`. Each private lease starts its own loopback Responses stub and actual app-server, with no login or inference. Timings distinguish the first project read, native turn/start ACK, handoff and actual cleanup. Set `SWARM_CONTROL_METRICS=<30-trial summary.json>` to attach independent control latency with provenance. Sixteen logical members still use four-member cohorts; do not claim sixteen simultaneous native turns or real-model value.
