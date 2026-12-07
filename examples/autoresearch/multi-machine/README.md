# AutoResearch on two machines

Run the official FrontierCS-2 `binary_fuse_filter` task with one AnySwarm Runtime and two Linux Docker hosts. The controller runs the Research Service, Model Gateway and Pumpkin evaluator. Each host runs its own OpenSandbox service and receives a configured share of the Agents. All Agents use the same research Board.

The example uses the public `@anyswarm/core` SDK. [The Provider](provider.ts) assigns each Agent to one of the two authenticated Lifecycle endpoints and reuses the SDK's OpenSandbox manager for startup, file transfer and cleanup. [The configuration](config.ts) uses the existing AutoResearch Harness and evaluator.

## Prepare both hosts

Install the same AnySwarm build on both Linux x86-64 hosts, with Docker and the same Pi or Codex executor. Follow the [AutoResearch prerequisites](../README.md) for the controller's Git LFS, Pumpkin and Docker Buildx dependencies. On the controller and the remote host, run the local setup with the same executor. The commands below use Pi and reserve port 18538 on each host.

```sh
anyswarm setup --mode local --backend pi --endpoint http://127.0.0.1:18538/v1
anyswarm doctor --smoke
```

Choose the controller's prepared Worker from the setup or doctor output. Make the same image available on both Docker engines. For a Worker built locally, use its full image ID and transfer it over SSH. Then compare the two outputs from `docker image inspect`.

```sh
export REMOTE='operator@worker-host'
export ANYSWARM_WORKER_IMAGE='sha256:YOUR_CONTROLLER_WORKER_IMAGE_ID'
docker save "$ANYSWARM_WORKER_IMAGE" | ssh "$REMOTE" docker load
docker image inspect --format '{{.Id}}' "$ANYSWARM_WORKER_IMAGE"
ssh "$REMOTE" docker image inspect --format '{{.Id}}' "$ANYSWARM_WORKER_IMAGE"
```

The controller reaches the remote Lifecycle and Worker transport through an SSH forward. The remote server and Docker-published Sandbox ports stay on loopback. Keep this command running in a separate controller terminal until the Run finishes and cleanup is complete.

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18539:127.0.0.1:18538 operator@worker-host
```

Choose a private IPv4 address assigned to the controller and a free port. Docker containers on **both** hosts need to reach that address and port. The command above forwards Lifecycle traffic from the controller to the remote service. Worker callbacks travel back to the controller over the private network. The Runtime listens on the chosen address, and `dns+nft` restricts each Worker to that exact callback IP and TCP port.

Local setup records the Lifecycle key under `apiKey` in `~/.config/anyswarm/opensandbox.json` for the account that ran setup. If that account configured `ANYSWARM_CONFIG_DIR`, use its `opensandbox.json`. Load the **remote** key into the controller shell with the hidden-input command below. The controller Lifecycle key comes from its own saved setup. Load the model settings on the controller as described in the [AutoResearch model section](../README.md#2-export-the-example-and-configure-your-model-and-budget).

```bash
export ANYSWARM_RUNTIME_PUBLIC_URL='http://192.168.50.10:18639'
export ANYSWARM_REMOTE_LIFECYCLE_URL='http://127.0.0.1:18539/v1'
read -rsp 'Remote OpenSandbox Lifecycle API key: ' ANYSWARM_REMOTE_LIFECYCLE_KEY
printf '\n'
export ANYSWARM_REMOTE_LIFECYCLE_KEY
```

## Export and run

```sh
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
export ANYSWARM_PLACEMENT_FILE="$PWD/placements.jsonl"
npm exec -- anyswarm run ./prepare-demo.ts --config ./multi-machine/config.ts --check
npm exec -- anyswarm run ./prepare-demo.ts --config ./multi-machine/config.ts
npm exec -- anyswarm run ./project.ts --config ./multi-machine/config.ts \
  --prompt 'Run the FrontierCS-2 task.' --output-dir ./runs
```

The default runs one Agent on each machine for two minutes. The timer begins once both Agents are ready. The preparation check authenticates both Lifecycle endpoints and checks controller headroom and the local Worker image. Sandbox startup verifies the egress policy, callback connectivity and Worker compatibility.

To run the 32-Agent configuration, set the split and time before repeating the check and Run commands.

```sh
export ANYSWARM_CONTROLLER_WORKERS=24
export ANYSWARM_REMOTE_WORKERS=8
export ANYSWARM_WORK_SECONDS=900
```

Allow 2 vCPU and 4 GiB RAM per Worker on its assigned machine. Budget another 6 vCPU and 10 GiB RAM on the controller for the submission bridge, active evaluator and Runtime. This split calls for about 54 vCPU and 106 GiB RAM on the controller and 16 vCPU and 32 GiB RAM on the remote host. The example uses the official train grant and performs one final on the selected candidate. Work after the search timer includes settlement, evaluation and cleanup.

## Verify placement and replay

Each line in the optional `ANYSWARM_PLACEMENT_FILE` records the Runtime, Agent, Sandbox and chosen host. Match those IDs with the running containers on each Docker engine. For example, run `docker ps --filter "ancestor=$ANYSWARM_WORKER_IMAGE"` on each machine during the Run.

Open Trace Viewer with `npm exec -- anyswarm trace --root ./runs`. The **Research** and **Model** tracks show shared work and model activity, and `research-result.json` reports the actual official admissions, final verdict and cleanup. After completion, confirm both hosts have deleted this Run's Sandbox IDs.

One 24+8 run of this workload used GPT-6 Luna and ran for 15 minutes. All 32 Agents made model requests. The shared Board recorded 68 cross-host reviews and three cross-host candidate derivations. Three remote Agent loops ended early after upstream HTTP 503 responses. The official evaluator returned 26 train results and a valid final score of 48.424 with a strict FAIL verdict. The Run and both deployments confirmed Sandbox cleanup.
