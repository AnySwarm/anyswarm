# Optional Service examples

These directories show how an application supplies an additional capability.
Complete collaboration systems are listed in
[the use-case index](../../use-cases/README.md). Add these Services when an
application needs their operations.

| Example | What it demonstrates | Deployment |
| --- | --- | --- |
| [Persistent Board](persistent-board/README.md) | SQLite transactions, role-specific grants, a replacement reader and Viewer state. | In-process SQLite or a separately started Python HTTP server. |
| [Agent Control](agent-control/README.md) | Explicit built-in `agent` grants, input admission, stop and Runtime close receipts. | A Pi Worker with Bash. Core registers `agent`. |
| [Managed MCP and process](mcp-managed/README.md) | MCP discovery and content, owned process recovery and attached shutdown semantics. | Linux and local Node processes. The Agent workload also uses a Pi Worker. |
| [GitHub issues](github-issues/README.md) | A public SDK adapter invokes a scoped, read-only host CLI operation. | Install and authenticate `gh` on the application host. No extra container. |
| [Mathlib Search](mathlib-search/README.md) | A domain search provider used by TaskPool and the Substrate FATE benchmark. | Explicit source-built HTTP provider with Loogle or a pinned source tree. |

Persistent Board, Agent Control and Managed MCP use the same installation,
copy, build and start commands. Set `ANYSWARM_SDK_ARCHIVE` to the verified
archive's absolute path. After starting, use the verified result and cleanup
receipt from each README to check the Run.

For a smaller two-Agent handoff, see
[Messages](../messages/README.md). It demonstrates registration, per-Profile
grants, an in-process adapter and an existing HTTP JSON v2 service.

The Mathlib example retains the older HTTP JSON v1 service-bundle protocol.
Run it from a checkout. The [search service](mathlib-search/service.ts) still
imports error types from `src/errors.ts`. Copying the example directory alone
omits this dependency.

See [Services](../../docs/en/services.md) for the supported public SDK contract.
