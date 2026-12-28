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

A shared hour includes the default 30-second kickoff staggering. No new generation
is admitted in the final 15 minutes. At the deadline the model route seals and the
adapter captures the current `main` commit and downloads an archive of that exact
commit. It then stops workers, revokes identities and removes services. Results
include the Host record, resource ledger, archive digest and cleanup observations.
Incomplete cleanup appears in `errors` and private cleanup evidence.

`rehearseAgensh` is a controlled transport check with real local services and native
clients. Scripted Responses exercise four seats, Board publication, explicit
retirement, replacement, thread resumption, deadline notices and cleanup. Its
accelerated clock and deterministic outputs are engineering evidence; they do not
establish model performance or a Pandoc score. Formal model runs require the
caller's separate registration and authorization, an unaccelerated hour and all
four seats.
