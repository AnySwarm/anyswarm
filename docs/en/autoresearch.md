---
title: AutoResearch
description: Independent research peers, shared patch reviews, and trusted evaluation; current FrontierCS-2 requirements and pending compact setup.
section: APPLICATIONS
order: 9
---

AutoResearch is a finite research application built on the same SDK as the simpler examples. Equal peers work in separate Sandboxes, choose directions, propose patches, and inspect and review one another’s candidates. The host owns the shared research Service, budget and Evaluator. See the [application README](../../examples/autoresearch/README.md) and [implementation manual](../architecture/28-autoresearch.md).

## What the application delivers

The input is a target project, a research goal, a scoring direction and budget, plus trusted evaluation code. Peers receive working copies and can share candidate findings through the research Service. Before evaluation the host freezes the candidate; an evaluator result is attached to that candidate identity rather than accepted from the Agent’s own claimed score.

The result retains candidate authors and hashes, reviews, admitted training evaluations, selection and final evaluation records, and cleanup status. Inspect those records together in `anyswarm trace --root ./runs`. A valid low-scoring candidate is different from an invalid candidate or a Run without one. A review comment is not an evaluator result.

## Current prepared path: FrontierCS-2

The supplied preparation targets the pinned FrontierCS-2 `binary_fuse_filter` task. It is a substantial integration, not the first-run CLI tutorial. It requires Linux x86-64, Git LFS, Python 3, local Docker, an authenticated OpenSandbox deployment with `dns+nft` egress, a compatible Pi Worker and the configured Kimi K3 Responses route.

Follow the [complete preparation instructions](../../examples/autoresearch/README.md#frontiercs-2-quickstart), using source and package versions that match:

```bash
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
npm exec -- anyswarm run ./prepare-demo.ts
npm run start -- --config ./frontiercs2-config.ts \
  --prompt 'Run the prepared FrontierCS-2 task.' --output-dir ./runs
```

Preparation checks the environment, fetches pinned materials, verifies the Pumpkin release, builds images and performs a no-model reference evaluation. Route reachability and that reference evaluation do not verify model inference. The provided smoke configuration uses four K3 peers, a twelve-minute work window and eight training admissions; these are its application budget, not a claim of measured success or the benchmark’s total allowance. Initial builds can take several minutes.

For another project, provide a `ResearchConfiguration` and trusted `train`/`final` evaluator callbacks as described in [Run your own project](../../examples/autoresearch/README.md#run-your-own-project). Candidate code belongs in an evaluator-owned isolated environment. The host chooses baseline material and scoring rules independently of Agent edits.

## Evidence and current status

The [implementation manual](../architecture/28-autoresearch.md) describes the current workflow and evidence files. Historical runs must be read with their original source revision, model, target and evaluator; they do not validate the latest package automatically. This page publishes no new benchmark result. A [historical Sol integration record](https://github.com/AnySwarm/anyswarm/pull/342#issuecomment-7367739060) documents an earlier run; it is not current-package acceptance. The website’s `release-notes` Trace fixture is unrelated to AutoResearch and provides no research evidence.

A compact configuration that an ordinary supported model can run on a local directory, complete end-to-end acceptance and refreshed public research evidence remain part of [#337](https://github.com/AnySwarm/anyswarm/issues/337). They are not available as a new command or preset on this page. To try the SDK with less setup, use [First Harness](first-harness.md) or [Parallel Swarm](build-your-harness.md).
