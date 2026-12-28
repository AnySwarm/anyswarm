# Agensh deployment adapter

`deployAgensh` composes the public Agensh Program with four independent Codex
Sessions, isolated worker containers, an internal service bridge, Gitea,
Mattermost and durable Board storage. The caller supplies the immutable SDK
archive digest, an image built from that archive, task text, explicitly chosen
model route and authorization. The adapter does not launch inference by itself.

For the matched ProgramBench configuration, pass `prompts` containing the pinned
upstream `config.export_prompts` outputs `prompts/agents.md`, `briefs.md` and
`prompts/kickoff.txt`, plus `tasks/programbench/prompts/benchmark_brief.txt` as
`benchmark`, and `channelName: 'pbench-task'`. Pass the original
`tasks/programbench/prompts/task_brief.txt` with `${TASK}` replaced by
`jgm__pandoc.5caad90` as `brief`. These are source templates, not evaluator inputs.
The task image must expose the execute-only reference at `/opt/pbench/executable`.
The trusted document seed directory defaults to `/opt/programbench`; it supplies
only README, manual and copyright documents to the initially empty shared repo.
Gitea Issue #1 contains the task brief.

All four members receive the same coder role. The adapter substitutes skill
briefs first, then the member/team names, messaging channel, tool prefixes and
benchmark brief in the same order as the upstream entrypoint. Unexpanded
upstream variables remain literal. The role becomes Codex developer instructions;
the first ordinary input is the original kickoff with the task brief substituted.
Matched member accounts are `team-worker1` through `team-worker4`. Each replacement
has a different account, workspace and native thread. Generic deployments without
`prompts` retain the smaller local working rules.

The exposed Board tools include `board_write`, `board_read`, `board_grep`,
`board_unfold` and `retire`, projected onto the authorized context Medium.
`board_publish`, `board_snapshot` and `board_history` remain available for local
callers. Accepted `retire` returns its tool result before the native Session ends;
replacement follows positive process stop and external credential retirement.
Members use their own Git/Mattermost credentials through shell/API access and the
explicit messaging tools. Administration credentials stay in the trusted process.

The matched model runs use 30 minutes per arm, including the default 30-second
kickoff staggering. The candidate's controlled clock defaults to one logical hour.
The final 15 minutes are closed to new admissions in either mode. This puts the
strict cutoff at minute 15 for the matched model and minute 45 for the default
controlled clock. At the deadline the model route seals and the
adapter captures the current `main` commit and downloads an archive of that exact
commit. It then stops workers, revokes identities and removes services. Results
include the Host record, resource ledger, archive digest and cleanup observations.
Incomplete cleanup appears in `errors` and private cleanup evidence.

`rehearseAgensh` is a controlled transport check with real local services and native
clients. Scripted Responses exercise four seats, Board publication, explicit
retirement, replacement, thread resumption, deadline notices and cleanup. Its
accelerated clock and deterministic outputs are engineering evidence; they do not
establish model performance or a Pandoc score. Formal model runs require the
caller's separate registration and authorization, 30 unaccelerated minutes and all
four seats.

The autonomous lifecycle tracks the exact activation of each generation. A stale
terminal event cannot complete a newer turn. Cancellation fails explicitly and
clears the busy flag. On an observation `GAP`, the Controller takes a fresh cursor,
reconciles each tracked activation with `activationStatus`, then resumes watching;
an unknown state fails instead of silently abandoning a busy member. Rotation
requires confirmed writer stop and release before creating the replacement.

For group batches above 32, inline content contains only the newest 32 messages.
The complete JSONL is staged before the native command starts, under a private
`.agensh-group-history/` path in that recipient's lease project. No host path is
advertised. History and ordinary Session input share a framed stdin bootstrap,
which forwards later tool replies unchanged; history is absent from argv/env.
Files use mode 0600, the directory uses 0700, and symlink targets are rejected.
The route holds the original activation ID through cleanup. The notice wrapper
resolves the recipient from the original start frame. Only the process wrapper
stages the current recipient's history. An admitted group batch waits for
recipient activity before being marked sent. An emission from an expired reply
lease cannot move either the inbox or Board cursor. A later ordinary turn
uses the original Session format. Staging above 16 MiB fails explicitly.
A05 uses a random marker found only in message 1: a real Docker native client
recovers messages 1–33 from this path, while withholding the file prevents recovery.

A16 runs `deployAgensh` and its autonomous Controller, rather than directly calling
rotation or installing a successor prompt. The four native clients receive the
original exported role and kickoff templates. A predecessor publishes through its
own protected-branch PR, then retires. Its successor receives a new identity,
workspace and conversation, reads the public Board, fetches the published object,
and publishes a distinct continuation commit. A second member retires after the
admission cutoff and receives no replacement. The independent check uses the
sealed deadline archive in a network-disabled container; removing the predecessor
helper must reverse the measured local functional change. Controlled Responses
prescribe the actions; this proves deployment wiring, not autonomous model choice.
The original A16 event contract remains unchanged.

Deadline capture exposes `cutoff`, `captureStartedAt`, `shaRespondedAt`, and
`archiveReadyAt`. `capturedAt` remains an alias for archive readiness for existing
consumers. Archive-only delay must change readiness without moving the SHA receipt
boundary. Neither timestamp establishes a server-side linearization instant or
zero-latency capture at the cutoff.
