# AutoResearch with FrontierCS-2

Run a team of independent research peers on the official `binary_fuse_filter` task. The peers write patches, inspect each other's work and share train feedback. At the end, the trusted evaluator runs the official final on the selected patch. Open Trace Viewer during the run or replay it afterward.

## 1. Install and choose your backend

Use a Linux x86-64 controller. The CLI supports Node.js 22.19 or newer. The exported TypeScript example is tested with Node.js 24 LTS. Install Git, Git LFS, Python 3, Docker Engine and Docker Buildx. For a new Debian 13 VM, install Docker Engine 29 and its Buildx plugin from Docker's apt repository. Debian 13's stock Docker 26 can pass the image-store check and still fail when Pumpkin tags a just-built image. [Install Docker Engine on Debian](https://docs.docker.com/engine/install/debian/)

```sh
sudo apt-get update
sudo apt-get install git git-lfs python3 ca-certificates curl xz-utils util-linux
sudo systemctl enable --now docker
docker version --format '{{ .Server.Version }}'
docker buildx version
docker info --format '{{ .DriverStatus }}'
```

If those Docker commands report permission denied on your own Linux VM, add your account to the Docker group with `sudo usermod -aG docker "$USER"` and open a fresh login session before retrying. Keep Docker management access on the controller. [AnySwarm setup guide](https://anyswarm.github.io/anyswarm/docs/quickstart/)

Before running AnySwarm setup, verify that the Docker output contains `io.containerd.snapshotter.v1`. Pumpkin needs the containerd image store to resolve pinned images by digest. On a fresh Linux VM where the marker is absent, add `"containerd-snapshotter": true` under `"features"` in `/etc/docker/daemon.json`, run `sudo systemctl restart docker`, and check again. Existing images and containers from the previous store become hidden when switching stores. On a shared host, choose or provision a suitable Docker context first. [Docker image store setup](https://docs.docker.com/engine/storage/containerd/)

Install the CLI from a release that includes this example using `npm install -g @anyswarm/core`, or use `npm install -g /path/to/anyswarm-core.tgz` for a supplied candidate archive. A user-owned Node installation lets you install these packages without `sudo`. If you choose Pi, install the executable before setup:

```sh
npm install -g @earendil-works/pi-coding-agent
anyswarm setup --backend pi
anyswarm doctor --smoke
```

If you choose Codex, install its executable, choose a Responses model, then use `anyswarm setup --backend codex` and `anyswarm doctor --smoke`. Use `--backend-path` if your executable is outside your shell path. For an existing deployment, set its Lifecycle URL and API key and use `anyswarm setup --mode existing`. Make the matching Worker image available on that deployment, configure `dns+nft` egress and a callback URL reachable from the Workers, then repeat `anyswarm doctor --mode existing --smoke`. Pumpkin and its judges still run on the controller's selected Docker daemon.

## 2. Export the example and configure your model and budget

```sh
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
```

Edit `frontiercs2-config.ts`. Its default export is the shared configuration for prepare and run. The supplied template reads these values from the current shell. Use the provider’s full HTTP request URL. Load the token from your own credential store.

| Setting | What to supply |
| --- | --- |
| `ANYSWARM_MODEL_PROVIDER` | Your provider label |
| `ANYSWARM_MODEL_ID` | Exact model ID at the upstream |
| `ANYSWARM_MODEL_URL` | Full HTTP(S) request endpoint ending in `/v1/responses` or `/v1/chat/completions` for the built-in transports |
| `ANYSWARM_MODEL_PROTOCOL` | `responses` by default. For Pi with Chat Completions, set `chat-completions` |
| `ANYSWARM_MODEL_TOKEN` | Bearer token if the endpoint requires one. Load it into your shell from private storage |
| `ANYSWARM_AUTORESEARCH_STATE_DIR` | Optional path for prepared material and reference records |

For a Responses endpoint, replace the placeholders in this shell snippet. Keep the same shell or load the same settings before prepare and run.

```bash
export ANYSWARM_MODEL_PROVIDER='my-provider'
export ANYSWARM_MODEL_ID='model-id-from-my-provider'
export ANYSWARM_MODEL_URL='https://my-provider.example/v1/responses'
# Skip these two lines if your endpoint needs no bearer token.
read -rsp 'Model token: ' ANYSWARM_MODEL_TOKEN && printf '\n'
export ANYSWARM_MODEL_TOKEN
```

You can supply an ordinary `ModelConfig` in the TypeScript file instead. For a reasoning model outside the executor catalog, set its catalog-backed `capabilities` with `contextWindow`, `maxOutputTokens`, `tools: true` and `reasoning`. Use `model.upstream.headers` for custom authentication. Supply `executor`, `image`, `sandbox` and `connection` to override your saved setup.

The template reserves two peers, a shared 12-minute search window, four train admissions and 128 new model requests across the team. You can edit `goal` and `budget`. An omitted `maxModelRequests` leaves the Gateway's request count uncapped. Set `continueAfterTrainBudget: true` if peers should keep reviewing and testing locally until another stop condition. The app budget and Pumpkin's official grant are reported independently.

The configuration accepts up to 32 peers. The [two-machine example](multi-machine/README.md) uses two Docker OpenSandbox deployments with an explicit Worker split. On a multi-node Kubernetes deployment, point the configuration at its single Lifecycle endpoint and Kubernetes places the Sandbox Pods. In either case the controller keeps the team's research state, model budget and official Pumpkin evaluation.

### Use the pinned comparison tasks

Set `task` to `binary_fuse_filter`, `babble_anti_unification`, `parallel_dbscan` or `bbq_packet_scheduling` in `frontierDemo()`. Use a separate `home` for each task. Also supply `pumpkinContainerd: { socket, namespace, buildkit }` for a dedicated local containerd namespace and its BuildKit containerd worker. Run both services and put `ctr`, `buildctl`, and `zstd` on the Host's path. Preparation verifies the no-model reference with each task's own judge and grants. OpenSandbox continues to use its configured Worker deployment.

For a matched executor comparison, use `reviewDelivery: 'turn-boundary'` in both configurations. The [FreeHand example](freehand/README.md) builds the pinned ACP Worker and shows how to supply a Responses model to it. Use the same image and task materials in both arms.

## 3. Check and prepare

```sh
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts --check
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts
```

Read the `ACTION` lines to see which command or configuration field to fix. `--check` reports configuration, authentication, endpoint reachability, placement and available capacity. It makes a bounded HTTP HEAD probe to the model route and reports inference as unattempted. A successful real tool turn and continuation during the run establish actual inference.

| If a check reports an action | Where to start |
| --- | --- |
| `model-config` | Check the exact model ID and request endpoint. Codex uses Responses. Pi can also use Chat Completions. |
| `model-http` | Check controller DNS and outbound access. For HTTP 401/403, check the model token and provider access. |
| `opensandbox`, `callback` or `worker-image` | Repeat `anyswarm setup` and `anyswarm doctor --smoke` for the selected backend. Existing deployments also need a Worker-reachable callback and the matching image. |
| `run-capacity` or `storage` | Compare the plan below with the reported controller resources. Check both the state directory and `TMPDIR`. |
| `task-materials` | Run prepare. Use a different state directory when switching Docker contexts. |
| Pumpkin reports `can't be tagged` and `No such image` after a build | Check the server version and Buildx on the selected context. Try Docker Engine 29 with Docker's Buildx plugin and the containerd image store, then rerun prepare. |

| Phase | Controller plan when Workers are local |
| --- | --- |
| Prepare | 8 vCPU, 14 GiB RAM for the reference or bridge check, controller and build headroom |
| Run, two Workers | 10 vCPU, 18 GiB RAM |
| Run, four Workers | 14 vCPU, 26 GiB RAM |

Each Worker, the submission bridge and the active judge have a 2 vCPU / 4 GiB allowance. For remote Workers, check their capacity and image separately. The controller still needs its own Docker capacity. Allow 12 GiB on the state mount, 1 GiB for temporary files and at least 25,000 free inodes on both mounts. No GPU is required.

Preparation fetches the pinned task and dependencies, checks Pumpkin, completes a no-model reference train and final and validates the submission bridge. The first prepare can take several minutes. Repeat the same command to reuse verified material and keep existing records.

## 4. Run and verify the result

```sh
npm exec -- anyswarm run ./project.ts --config ./frontiercs2-config.ts --prompt 'Run the FrontierCS-2 task.' --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

Run the Trace command in another terminal to watch live. For a remote controller, use `ssh -N -L 8787:127.0.0.1:8787 user@controller` with your connection options. Open `http://127.0.0.1:8787` in your browser. Select the matching Run and use the **Research** track. Search by candidate ID or patch SHA-256, open the candidate and follow the related full-read, review, train and final records. **Related evidence** opens the saved patch with SHA-256 verification. The **Model** track shows the actual request intervals and saved upstream responses for each peer. Reopen the same Run after it finishes to replay it.

The Run directory contains:

- `research-result.json` with goal, model, budget, actual use, candidate list, best, selected, typed final result and separate cleanup receipts.
- `<runtime-id>/candidates/*.patch` with the immutable candidate files and `research-events.jsonl` with their research events.
- The `pumpkin/<run-id>/` record with the official admission and final verdict. Match the candidate's patch hash and the official payload digest in the research journal. Final metrics stay on the controller.

To inspect the selected patch against the clean baseline, copy the prepared state's `reference/tasks/binary_fuse_filter/repo` directory to scratch, then run `git apply --check /absolute/path/to/candidate.patch` and `git apply /absolute/path/to/candidate.patch` from the copy. The original official final is in the Run's Pumpkin record. Leave the prepared starter intact for the next run.

The final result distinguishes a valid score, objective attainment, rejection and an unconfirmed result. Set `targetScore` to add a numeric objective. The official comparison with the reference is recorded separately. The research timer starts when all peers are ready. Prepare, train settlement, final and cleanup take their own time. If cleanup is pending, use the recorded Runtime receipt and Pumpkin run/container IDs to check those specific resources. Keep those records until reconciliation.

## Use your own project and evaluator

```sh
anyswarm --harness autoresearch --config ./research.ts --prompt 'Your research objective' --output-dir ./runs
```

Default-export a `ResearchConfiguration` from trusted TypeScript. Choose `targetPath` relative to the launch directory, or pass `--cwd`. Set `goal`, `direction` (`max` or `min`), optional `targetScore`, `budget`, `model`, `executor`, `image`, `sandbox` and `connection`. Use the exported `frontiercs2-config.ts` as the model and backend example.

Implement `evaluator.train(patch, signal, admitted)` and return `{ valid, score, feedback }`. Set `valid: true` for a legal zero score. Call `admitted(jobId)` when a trusted external job is accepted. Implement `evaluator.final(patch, signal)` returning `{ status, score, meetsObjective, evidence }`. Use `status: 'valid' | 'rejected' | 'unknown'`, `score: null` if unknown, and `meetsObjective: null` when no application objective was evaluated. Legacy JSON output remains visible as unconfirmed evidence. `start` and `close` own evaluator resources. Report pending resources through `evidence()`.

Keep model credentials, judges and Docker management on the host. Run candidate code only in evaluator-owned isolation, apply each patch to a clean baseline, bound every callback and honor its abort signal. Evaluate the selected patch independently and keep final feedback out of the search loop.

See the [中文需求和配置提示](REQUIREMENTS.zh.md).
