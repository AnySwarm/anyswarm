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
