---
title: Command line
description: Command line · AnySwarm Program SDK
section: PROGRAM SDK
order: 13
---

Load a trusted ESM module with a default Program and named `options` and `limits`. Use erasable TypeScript outside `node_modules` or compile to JS. Reserve stdout for the JSON summary. `--record` creates a new private file. Only durable deployments can recover, using the original version and directory. The Run reference is written to stderr in durable mode. A terminal recovery returns no new verification. Exit status 0 for `verify` requires a consistent record.

```text
anyswarm run <module> [--input <JSON>] [--request-id <id>] [--record <new-file>]
anyswarm recover <module> --run <id> [--request-id <id>]
anyswarm inspect <record.json>
anyswarm verify <record.json>
```
