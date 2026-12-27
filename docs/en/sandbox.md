---
title: Process supervision and artifacts
description: Process supervision and artifacts · AnySwarm Program SDK
section: PROGRAM SDK
order: 8
---

Use `directoryProvider` with `processExecutor` for trusted Linux commands. A private directory tracks lease ownership. It cannot prevent filesystem or network access outside that directory. Configure `directoryArtifacts` to export selected private regular files before release. Process supervision requires procfs, pidfds and Python 3. Uncertain termination retains ownership for reconciliation. See [process execution](../architecture/30-swarm-program.md#m2a-process-execution).
