# Project scope

AnySwarm provides open-source tools for developers who build, run and inspect
multi-agent systems. The goal is that users can bring their models, change
collaboration mechanisms, and understand the resulting execution without
rewriting an Agent loop.

## Current implementation

The package contains a local peer CLI and an isolated SDK execution path. The
local CLI starts configured Codex or Pi processes. The SDK uses a Runtime,
Profiles and authenticated Services to assemble a host application, currently
named Harness in the public API. Services can implement messaging, shared
artifacts, task ownership or evaluation. They retain their own business rules.

Use the [documentation index](INDEX.md) for supported commands and SDK contracts.
The [architecture manual](architecture/INDEX.md) explains the code that runs.
Current APIs and reviewed proposals have different status. The next Core design
uses Controller for the user-authored control program; its resource model and
new interfaces require review before implementation and release.

## Product goals

- Core supplies reusable execution and management semantics.
- Build lets developers provide their models, tools, collaboration media and
  Controller.
- Run exposes a usable whole-system entry point.
- Analysis helps users inspect individual work and interactions, identify costs,
  and improve their system with evidence.

Published evaluations and public examples demonstrate these capabilities. They
are evidence for their stated task and configuration. They do not establish a
universal advantage from adding Agents. A comparison must account for task
inputs, context, execution resources, cost and independent result checks.

## Evaluation work

Existing [ProgramBench Pastel](../benchmarks/programbench-pastel/README.md) and
[PutnamBench TaskPool](../benchmarks/putnambench-taskpool/README.md) paths remain
opt-in workloads. Their dependencies and acceptance are defined with each
workload. The [experiment workflow](workflows/experiment.md) governs formal runs,
including resource approval, fixed inputs and evidence. An SDK example or passing
software test does not establish a scientific result.
