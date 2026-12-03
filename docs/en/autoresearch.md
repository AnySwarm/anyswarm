---
title: AutoResearch
description: Independent research peers, shared patch reviews, and official FrontierCS-2 evaluation with a configurable model and budget.
section: APPLICATIONS
order: 9
---

AutoResearch is a finite research application built on the same SDK as the simpler examples. Equal peers work in separate Sandboxes, choose directions, propose patches, and inspect and review one another’s candidates. The host owns the shared research Service, budget and Evaluator. See the [application README](../../examples/autoresearch/README.md) and [implementation manual](../architecture/28-autoresearch.md).

## What the application delivers

The input is a target project, a research goal, a scoring direction and budget, plus trusted evaluation code. Peers receive working copies and can share candidate findings through the research Service. Before evaluation the host freezes the candidate; an evaluator result is attached to that candidate identity rather than accepted from the Agent’s own claimed score.

The result retains candidate authors and hashes, reviews, admitted training evaluations, selection and final evaluation records, and cleanup status. Inspect those records together in `anyswarm trace --root ./runs`. A valid low-scoring candidate is different from an invalid candidate or a Run without one. A review comment is not an evaluator result.

## Run the official FrontierCS-2 task

The prepared example uses the pinned `binary_fuse_filter` task. Use an AnySwarm build containing [#359](https://github.com/AnySwarm/anyswarm/pull/359), a Linux x86-64 controller, Git LFS, Python 3, Docker Engine and Buildx with the containerd image store, and an authenticated OpenSandbox deployment with `dns+nft` egress. Prepare the Worker for your selected executor and configure a supported model. See the [setup instructions](../../examples/autoresearch/README.md#1-install-and-choose-your-backend) for the Docker, capacity and callback requirements.

```bash
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
# Set your model credentials and edit frontiercs2-config.ts as needed.
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts --check
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts
npm run start -- --config ./frontiercs2-config.ts \
  --prompt 'Run the FrontierCS-2 task.' --output-dir ./runs
```

The template starts with two peers, a shared 12-minute work window, four training admissions and up to 128 new model requests across the team. `--check` probes dependencies, routing and capacity without model inference. Preparation builds the official judge images and runs an independent no-model reference. Consult the [application README](../../examples/autoresearch/README.md#3-check-and-prepare) for the resource plan and reference requirements.

For another project, supply a `ResearchConfiguration` and trusted `train` and `final` evaluator callbacks. Run candidates in the evaluator's isolation and choose baseline material and scoring rules independently of the peers. [Run your own project](../../examples/autoresearch/README.md#use-your-own-project-and-evaluator)

## Recorded evidence

- A native four-peer GPT-6.1 Sol run reached **53.071242 / strict PASS** on the independent final. The record links exact candidate bytes to official train and final payloads, and confirms cleanup. [Four-peer evidence](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7383137655)
- The native two-peer GPT-6.1 Sol run finished with a valid independent final at **51.564952 / strict FAIL** against the official reference. The record shows cross-peer review, a derived candidate, and separate Runtime and evaluator cleanup. [Two-peer evidence](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7384158140)
- A clean Debian VM reached official reference evaluation after setup and image builds. Train and final reached their time limits under QEMU-TCG. [VM evidence](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7384227687)

The public website's `release-notes` fixture illustrates how to navigate Trace. The benchmark results above come from the separately linked Run records. To learn the SDK with fewer dependencies, use [First Harness](first-harness.md) or [Parallel Swarm](build-your-harness.md).
