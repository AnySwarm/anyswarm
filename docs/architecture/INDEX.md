# Architecture manual

Start with [the SDK cutover](31-program-cutover.md) for responsibilities, removed features and operator decisions. Then follow a Run through [setup, scheduling, storage, recovery, gateway accounting and experiments](30-swarm-program.md). The Build, Run and Analysis interfaces share the same references and command receipts.

| Reference | Use |
| --- | --- |
| [Model inputs](08-prompts.md) | How trusted configuration, task data and tool replies reach a model |
| [Session Profiles](32-sessions.md) | Connect a scoped native session to a member and retain its private thread |
| [Expressiveness examples](33-expressiveness-examples.md) | Choose collaboration rules in Programs and media |
| [Native clients](34-native-sessions.md) | Codex, Pi, DSH and FreeHand protocols, settings and failures |
| [Execution environments](35-execution-environments.md) | Worktrees, Docker and OpenSandbox allocation, isolation and cleanup |
| [Experiment verification](36-expressiveness-verification.md) | Freeze the installation, control work windows and evaluate sealed deliveries |
| [Reference behavior](37-reference-fidelity.md) | Verify individual behaviors against source, public rules and local contracts |
| [Live control](38-live-control.md) | Background owner, plugin/CLI/MCP, revisions, local sign-in and release evidence |
| [SDK and CLI](10-api-reference.md) | Package surface and the shared definitions |
| [Private storage](11-storage-reference.md) | Exact SQLite schema declarations |
| [Public website](22-website.md) | Stable vs development documentation, builds and delivery |
| [Source inventory](source-map.json) | Fingerprints and chapter assignments |

The [SDK guides](../INDEX.md) explain how to use the package. The [M4 experiment contract](../designs/swarm-program/M4.md) explains what the assertions establish. Prior release behavior belongs to the historical revision. No older runtime or recovery reader is distributed with the current checkout.
