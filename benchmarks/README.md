# Benchmark inputs and independent checks

The executable infrastructure evaluation lives in [test/m4](../test/m4). See the [evaluation design](../docs/designs/swarm-program/M4.md) and the [routing microbenchmark](../scripts/measure-routing.ts).

This directory retains independent problem inputs, oracles, registration checks and run-window utilities. Their old application launchers required the retired runtime. To reproduce a historical run, use its exact archived source revision and deployment. The last pre-cutover tree is [0dcde79](https://github.com/AnySwarm/anyswarm/tree/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/benchmarks). No old launcher participates in the new build.
