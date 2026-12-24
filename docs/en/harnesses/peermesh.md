---
title: PeerMesh
description: Peer-to-peer engineering team coordinating through soft Board claims, Mattermost channels and direct messages, and host-verified Gitea pull requests.
section: HARNESSES
order: 12
---

**PeerMesh** (`use-cases/peermesh/harness/`) models a flat team of 2–8 peer engineers with no central dispatcher and no exclusive task locks. Each peer has its own Gitea account, Mattermost account, persistent Pi session, and Git checkout. Peers choose work on personal branches, post advisory `CLAIM` notes and updates on a shared Board, discuss in team chat and DMs, and land PRs into protected `main` through host verification.

## Quick run (CLI)

Configure your Gitea, Mattermost, Board, and model host variables (see [use-cases/peermesh/README.md](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/README.md)), then launch against any project directory:

```bash
cd my-project
anyswarm --harness peermesh --prompt "Fix the parser using the project tests"
```

PeerMesh creates a shared project repository and issue from the directory and prompt, giving each peer its own Sandbox and branch. See the sections below for session controls, Services, per-peer Router, and the JSON-line foreground runner.

## Session input and member stop

The PeerMesh module default-exports a standard `Harness` (see [Your First SDK Harness](../first-harness.md)) shared across SDK `createHarnessSession`, foreground CLI, and RPC, owning both workflow coordination and resource cleanup.

During a Run, `session.input({ recipient, input }, { requestId })` queues a directed user batch for a specific peer, and its Router reads fresh shared context when the batch begins. Stopping an individual member closes that peer's Router and event subscriptions before stopping its Agent; remaining peers continue normally until the Run closes and exports the final `main` archive.

## 1. Registered Services

[use-cases/peermesh/services/services.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/services/services.ts) registers three Services per run, binding every peer's container identity to its own provisioned accounts while keeping facility administrator and Service-adapter tokens on the host. Native Git uses a separate per-peer token supplied through `secretEnv`, as described below:

| Service | Operations | Purpose |
| --- | --- | --- |
| **`peermesh-context`** | `board_read`, `board_write`, `board_grep`, `board_unfold` | Shared Board entries typed as `FACT`, `OBSERVED`, `FAIL`, `PATCH_SUMMARY`, or soft `CLAIM` |
| **`message`** | `post_message`, `peer_list`, `send_dm` | Team channel announcements, peer discovery, and private peer-to-peer DMs |
| **`gitea`** | `issue_list`, `issue_read`, `issue_write`, `pull_request_list`, `pull_request_read`, `pull_request_write`, `comment_list`, `comment_write`, `pull_request_merge` | Issue/PR collaboration and host-verified merges into protected `main` |

Peers also push directly to their own Git branches using native `git` over the allowlisted Gitea origin (`Profile.network.allow`) with per-agent `secretEnv.GITEA_TOKEN`. Example commands inside a peer container:

```bash
# Share an advisory claim or finding on the Board
swarm peermesh-context board_write \
  --input claim.json --request-id claim-parser

# Send a direct message to another peer
swarm message send_dm --peer b --message 'I pushed lexer fixes on branch peer-a/lexer.' \
  --request-id dm-b-1

# Request a host-verified merge pinning the exact head commit SHA
swarm gitea pull_request_merge \
  --owner "$RUN_OWNER" --repo "$RUN_REPO" --index 3 --head-sha "$HEAD_SHA" \
  --request-id merge-pr-3
```

When a peer calls `pull_request_merge`, [delivery.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/delivery.ts) verifies the caller, repository, PR number, and pinned `head_sha` before merging into protected `main`. A stale commit SHA is rejected and requires a fresh merge check.

## 2. Per-peer router & mid-turn steering

In [team.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/team.ts) and [router.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/router.ts), each peer gets an independent serial router. Event subscriptions poll Mattermost and Gitea; successful Board writes also enqueue notices. The router delivers these events into the peer's persistent Pi session (`runInput` is the SDK helper for an exclusive Agent turn). This excerpt shows the project-run configuration; the complete factory also installs failure fencing and shutdown handlers:

```ts
const router = createPeerMeshRouter({
  workTimeoutMs: durationMs + 120_000,
  turnTimeoutMs: durationMs,
  maxBatches: 256,
  idleNudgeMs: 120_000,
  maxNudges: 8,
  mapping: { agentId: agent.id, workerId: peer.board.workerId },
  // Direct messages and Board updates steer an active turn at Pi's next tool boundary
  steerInput: (text: string, requestId: string) =>
    runtime.send(agent.id, text, {
      mode: 'steer',
      requestId,
      source: 'peermesh-peer-notice',
      steeringMode: 'all',
    }),
  // Full work batches run serially with a fresh Board snapshot prepended
  runInput: (text, wait) =>
    runInput(runtime, agent.id, text, { ...wait, signal }),
  readContext: async ({ signal }) =>
    (await board('GET', `/board/${boardId}/read?viewer=${peer.board.workerId}`, undefined, { signal })).rendered,
});
```

Key properties of this loop:

- **Live notices during work**: when a peer is actively running a batch, incoming DMs (`kind: 'dm'`) and new Board entries (`kind: 'board-entry'`) are delivered mid-turn via `steer` (`steeringMode: 'all'`), so peers react to teammates without waiting for the current batch to finish.
- **Idle nudges**: if a peer sits idle while the project window is still open, the router periodically nudges it to inspect shared Board state and continue useful work.
- **Closeout**: at the project deadline (or on `stop`), the host fences new deliveries, pins the final `main` commit, exports and hashes the `main` archive, then runs `runtime.close()` to collect each peer's Pi session and Git workspace (`collect: { paths: ['.'], includeGit: true, allowMissingGit: true }`). Unresolved merges, failed archives and unconfirmed execution remain explicit pending outcomes.

## 3. Configure and run PeerMesh

Create a project JSON file describing the shared issue and optional seeded files:

```json
{
  "title": "Build a color conversion CLI",
  "body": "Validate hex color input and print decimal RGB channels with usage examples.",
  "durationMs": 3600000,
  "seed": {
    "notes/requirements.txt": "Exit nonzero on invalid input."
  }
}
```

Configure the host environment variables (see [use-cases/peermesh/config.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/config.ts) and [use-cases/peermesh/README.md](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/README.md)) and launch via the foreground CLI:

```bash
export ANYSWARM_PEERMESH_PROJECT_FILE=./project.json
export ANYSWARM_PEERMESH_RUN_ID=color-cli-01
# Optional: override the default Worker image (DEFAULT_WORKER_IMAGE)
# export ANYSWARM_PEERMESH_IMAGE='your-registry.example/compatible-worker:tag'
export ANYSWARM_PEERMESH_MODEL_URL='https://your-model-endpoint/v1/responses'
export ANYSWARM_PEERMESH_PEERS=4
# Plus Gitea, Mattermost, and Board MySQL DSN host variables

anyswarm run ./scripts/run-harness.ts --config ./use-cases/peermesh/config.ts
```

Once `ready` is emitted, send JSON-line commands over `stdin` to observe or steer peers, or let the team run to its configured `durationMs`:

```json
{"id":"state","operation":"status"}
{"id":"more-a","operation":"input","input":{"recipient":"a","input":"Explain which file supports your claim.","requestId":"more-a-1"}}
{"id":"close","operation":"stop"}
```

Inspect saved reports, merge receipts, and archive digests afterward:

```bash
runtime_id=RUNTIME_ID_FROM_RESULT
anyswarm run ./scripts/read-harness-result.ts \
  --run-directory "./peermesh-runs/$runtime_id" \
  --runtime-id "$runtime_id"
```

## Source files

- Team assembly & lifecycle: [use-cases/peermesh/harness/team.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/team.ts)
- Per-peer router, steering & nudges: [use-cases/peermesh/harness/router.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/router.ts)
- Service wrappers (`peermesh-context`, `message`, `gitea`): [use-cases/peermesh/services/services.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/services/services.ts)
- Host PR merge verification & archive export: [use-cases/peermesh/harness/delivery.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/harness/delivery.ts)
- Example config & guide: [use-cases/peermesh/config.ts](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/config.ts) · [use-cases/peermesh/README.md](https://github.com/AnySwarm/anyswarm/blob/main/use-cases/peermesh/README.md)
