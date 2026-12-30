# Set up the live Codex journey

This page describes the unreleased #426 development candidate. Do not install npm latest and assume it contains this interface. Finish existing 0.7 Runs with their original binary before upgrading. The release/acceptance record is https://github.com/AnySwarm/anyswarm/issues/426.

Read-only preflight: verify Node.js 22.19+, the real Codex executable, the selected account's existing ChatGPT login, the exact project/worktree, dirty edits and existing Runs. Do not print or copy credentials, change account configuration, install Docker or start inference without the user's authorization.

Only local Codex on Linux (procfs, pidfds, /usr/bin/python3) and managed Docker on supported Linux hosts are in scope. macOS is unsupported. Signed-in model acceptance (R10) is blocked. Real busy-turn steering, model value, fresh plugin installation and interactive UI acceptance remain unverified.

Stop here for preflight. Continue only with separate installation approval. Both stable and candidate report 0.7.0. Obtain the approved tgz from the maintainer and set CANDIDATE to its absolute path. Stop if missing, untrusted or mismatched. Record the digest and compare with the [acceptance record](https://github.com/AnySwarm/anyswarm/issues/426#issuecomment-8222638148). Confirm the goal, scope, deadline and spending budget separately before launch.

```sh
(
  set -e
  test -f "${CANDIDATE:?}"
  expected=d1dfe989d21f3cf05ae1b22dc59f66ea3068fd26f0dcb077b7d3674ebac116d1
  printf '%s  %s\n' "$expected" "$CANDIDATE" | sha256sum --check -
  npm install -g "$CANDIDATE"
)
```

Continue only after successful installation.

```sh
anyswarm swarm --help
codex plugin marketplace add "$(npm root -g)/@anyswarm/core"
codex plugin add anyswarm@anyswarm-local
```

A newly activated plugin loads in a subsequent Codex session. The current conversation can use the CLI when execution/background supervision is permitted. Transfer a compact goal, findings, constraints, verification and budget; preserve the parent conversation. The nine actions are start/create/list/inspect/spawn/send/interrupt/stop/close. Use the same request ID and arguments to retry a lost response, and inspect its receipt before doing more work.

Local use needs no Docker or new API key. It references the selected existing account in place, creates fresh member threads and verifies bounded read-only/workspace-write policy with network and extra temporary roots disabled. Shared account/rollout state and the trusted same-UID limitation must be explained. A restrictive Codex shell can reap detached descendants; use loaded plugin MCP or an independently supervised terminal outside that lifecycle. Unsupported launch is explicit, not silently retried.

Borrowed mode shares the current dirty/untracked project. Managed mode seeds one retained project for the team. Scope withdrawal fences writers before replacement. Unknown writers block conflicting work. No automatic commits, resets, merges, cleanup of project data, credential copies, remote forwarding of local login or transparent owner crash recovery.

Keep task verification separate from turn completion. Show changes against the initial dirty baseline, checks and exit codes on stable inputs, stale/untested results, retained files, remaining writers/resources and unknown token/cost usage. Scripted tests do not establish real model value. For a busy peer, inspect its Host activation, interrupt it, confirm it stopped and only then send the next turn. See the [journey](./live/).

For a custom isolated workflow, follow the SDK Program guides rather than reviving removed Harness setup aliases. Plugin uninstall: `codex plugin remove anyswarm@anyswarm-local`; reinstall the approved archive and activate in a subsequent session. Do not adopt the old live registry.
