---
title: A team from your current Codex conversation
description: Start, reconnect and redirect bounded background peer work
section: GETTING STARTED
order: 2
---

This guide describes the **development candidate for #426**, not the public 0.7 CLI. Finish old Runs with their original binary before upgrading. The release gates, including macOS supervision and real signed-in acceptance, are tracked in [#426](https://github.com/AnySwarm/anyswarm/issues/426). Do not infer release readiness from a scripted test.

Install the reviewed archive using Node.js 22.19+ and an already installed Codex. The SDK and control service have no runtime npm dependencies.

This candidate supports local Codex on Linux (procfs, pidfds and Python 3) and managed Docker on supported Linux hosts. macOS offers controlled Codex with project-root text tools and no shell. Signed-in model acceptance (R10) is blocked. For a busy peer, interrupt the observed activation, confirm it stopped, then send the next turn. Live steering during a real model turn is unverified.

## Controlled Codex on macOS

Use a non-root account, Apple's system Python 3 and Git, and the signed OpenAI standalone Codex executable on PATH. Read the tool list before starting. The default is read-only. Both CLI and MCP use the existing ChatGPT sign-in by default. You can start from either client and inspect the same launch from the other when they share a worktree and control root.

```sh
anyswarm swarm start --backend codex --count 2 --time-ms 120000 \
  --permission workspace-write --goal 'Review notes.txt and write a corrected copy to reviewed.txt'
```

`project_read` reads text. `project_check` compares the entire text to an expected string without running any code. Only `--permission workspace-write` enables `project_write`. Files must be single-component, nonhidden ASCII names at the project root, owned by the user, UTF-8, non-executable and at most 64 KiB of UTF-8 text before JSON escaping. Links and common credential names are rejected. Replacements use mode 0600. Keep sensitive material outside the project and avoid simultaneous edits of the same file. No shell, test script, custom deployment, executable override or account-directory flag is available on macOS.

For an explicit authenticated local Responses service, the CLI also accepts `--responses-url http://127.0.0.1:PORT/v1 --model MODEL` with a dedicated `ANYSWARM_RESPONSES_KEY` supplied through the environment. Use only a trusted local service. This route sends model input and tool results to it and does not use the ChatGPT account. It is never chosen as a fallback. The candidate was exercised with a loopback protocol fixture. Real signed-in inference remains unverified.

A missing local account directory returns `MISSING_LOGIN` before launch. An inaccessible account directory returns `DENIED`. Replaying an earlier request ID with the original arguments returns that launch receipt even after a new team takes over. It leaves the new team untouched.

If a managed import fails or preparation exceeds its deadline and the final change is `managed.preparation-failed-before-start`, correct the seed selection or increase the deadline and start with a new request ID in the same project. Reusing the failed ID returns the original receipt. Older failures without this evidence can remain blocked.

Keep one control root and the project intact while any lease is pending. A missing exit proof prevents a replacement even if no PID is visible.

## Linux and general client setup

```sh
npm install -g /path/to/verified-anyswarm-candidate.tgz
anyswarm swarm --help
codex plugin marketplace add "$(npm root -g)/@anyswarm/core"
codex plugin add anyswarm@anyswarm-local
```

[Codex loads newly activated plugins in a subsequent session](https://learn.chatgpt.com/docs/plugins). A conversation you already started can use the installed CLI immediately when its execution environment permits background processes. Transfer the compact goal and already agreed constraints; keep your conversation open and continue your own work.

```sh
anyswarm swarm start --request-id upgrade-regressions \
  --goal 'Reproduce our SDK regressions, add tests and repair them. Preserve my edits. Leave docs to me. Do not commit.' \
  --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4 --continue
```

Save the returned `launch`, request ID and deadline. This acknowledgement is queryable preparation, not completed work. The real Run ID appears after allocation. Repeat **the same request ID and arguments** if a response is lost. Changing arguments under that key conflicts. A retry never extends the original deadline. A new request is a new Run; do not use it to bypass unresolved writers.

The default is the current Git worktree, including your dirty and untracked files. Peers share that one tree. You may edit concurrently; reports show observed changes and never attribute all edits to peers. No automatic commit, reset, branch merge or project deletion occurs. `--workspace managed` imports the Git-selected tracked and unignored files once into retained managed storage. Imports reject symlinks, private names and excessive input. On Linux choose an explicit trusted `--deployment /absolute/deployment.mjs` for a reviewed Docker/managed deployment. Local login is rejected for remote environments.

Sign in with Codex first. The local profile references your account directory in place and starts a new thread for each member. It never copies credentials. Provider and model come from that account configuration; `--model`, `--provider` and `--effort` explicitly override selection. On Linux, for a custom account or a PATH wrapper, specify the real installed executable with `--codex-binary /absolute/codex` and `--account-directory /absolute/account`. An API-route-only account is not a successful local ChatGPT login. `MISSING_LOGIN` requires fixing sign-in; no hidden fallback runs another model.

On Linux, an explicitly configured local API Gateway can be selected with `--auth-mode gateway --provider PROVIDER --model MODEL`. The provider name must resolve in the selected local Codex configuration. Gateway mode keeps the same trusted account-directory, sandbox, writable-root, approval and project checks, and does not accept a URL or credential from a goal, project file or model tool. The default `auth-mode chatgpt` still requires `account/read` to report a ChatGPT account. A missing provider or a provider/configuration mismatch fails before `turn/start`; authentication modes never fall back to one another.

Linux members request `workspace-write` by default, with network access disabled and no `/tmp` or TMPDIR write grant. `--permission read-only` also prevents the service from creating a goal file. Every actual policy is checked before model dispatch; approvals are declined. These are trusted, same-UID local sessions: native login/rollout state is shared in the selected account, while member HOME, temp, sqlite, logs and session bindings are private. A shared login is not a security boundary against a hostile process with your UID. A path restriction in your goal remains advisory inside the approved project.

A sandboxed Codex shell can reap detached descendants when its command ends. Use loaded plugin MCP, or a terminal/service outside that sandbox with permitted supervision. A launch never claimed within ten seconds becomes `BACKGROUND_UNAVAILABLE`; it is not replayed. A trusted Linux parent and a restrictive parent must be tested independently. Inspection never starts replacement work.

```sh
anyswarm swarm list
anyswarm swarm inspect --run LAUNCH --client my-review
anyswarm swarm spawn --run LAUNCH --count 1 --request-id add-peer
anyswarm swarm send --run LAUNCH --message 'New scope: reproduce only; leave source edits to me.' \
  --expected-revision 0 --redirect --request-id change-scope
anyswarm swarm interrupt --run LAUNCH --member PEER --expected-turn-id ACTIVATION --request-id interrupt-one
anyswarm swarm stop --run LAUNCH --member PEER --request-id retire-one
anyswarm swarm close --run LAUNCH --request-id close-team
```

`create` opens an empty team with the same finite deadline. `list` discovers all Runs for this worktree, including from a subdirectory. If several match, use `--run`. Sibling worktrees are separate. A targeted `send --member PEER` leaves the shared goal unchanged. A broadcast increments its revision; stale expected revisions conflict. Busy local Codex steering additionally needs the observed **native** turn ID in `--expected-turn-id`; otherwise input is queued for the next activation. `interrupt` checks the **Host activation** ID shown in `activation`. Do not confuse them. Retrying a mutation returns its existing pending or confirmed receipt and per-peer delivery results.

`--redirect` withdraws queued obsolete inputs and fences every affected writer before admitting replacements. An uncertain writer blocks replacement and later spawn. Already-written changes remain. Closing bypasses the input queue, cancels preparation, requests stop and exposes pending release. Repeated close with a new request can reconcile pending cleanup; keep the retained workspace and inventory. A lost owner exposes an unreachable, read-only snapshot. There is no transparent Host crash recovery.

Inspection reports active, waiting and blocked counts, remaining time, current/confirmed revisions, observed baseline/current hashes and a bounded delta. `--client` retains a cursor; an explicit `--cursor` can be used by a stateless client. `GAP_REFRESH` returns the full current snapshot with the retained delta window. Completed turns are not verification. Check the evidence file and rerun checks against stable inputs. The service retains no raw native final answer in its private summaries. Token usage and cost are `null` when unavailable; there is no exact spending/token cap.

By default a peer waits after one turn. `--continue` lets the built-in Program follow a changed `SWARM-EVIDENCE.md` after all peers are idle. Record reproducible checks, exit codes and remaining work there. Two consecutive rounds without new evidence pause with `NO_NEW_EVIDENCE`; a new owner instruction resumes work. There is no model polling. The deadline, per-turn time, member count, concurrency, activation count and queue limits apply separately. The default per-turn ceiling is thirty minutes; raise `--turn-ms` explicitly for a permitted long build. Evidence hashes establish a changed artifact, not correctness; inspect and independently verify the task's checks.

For an SDK Program and a no-model example, continue with [the source quickstart](quickstart.md) and [Program author guide](swarm-program.md). For live/offline compatibility and upgrade, see [the CLI reference](reference/cli.md).


See [the historical cleanup regression and shorter build/research/optimization examples](live-examples.md). Continuation now chooses explicit remaining recipients and records named independent checks through a trusted deployment reviewer; a hash alone never establishes verification.


The trusted local account selector prefers an explicit account directory, then inherited `CODEX_HOME`, then `~/.codex`. Only that account path is passed to the local owner; it is never copied or added to Docker member environments. Explicit executable/account options remain useful when a shell wrapper overrides configuration.

At handoff, the verifier compares the committed Git tree and observed dirty and untracked files before and after checks. If the inputs change or either inventory is incomplete, rerun stale checks on stable inputs. Changes reverted between observations and ignored dependencies require separate checks.

### Optional Linux project boundary

For a dedicated local Responses Gateway, set `ANYSWARM_CODEX_PROJECT` in the trusted Host environment to the exact canonical borrowed project root. Set `CODEX_HOME` to a separate private directory (0700) and place the native binary itself on PATH. CLI can also use `--codex-binary`. Only Linux x64 Codex 0.180.0 with SHA-256 `046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b` is supported. Keep the account, control root and project separate under /tmp or below /home/USER. Use a clean project without .codex or .agents. Only put files intended for members in it.

Scoped Git sessions mark the project untrusted for the current client process to prevent automatic trust writes. Shell writes still follow the requested permission. Use a dedicated account without any `projects` entries. A saved entry, even for this project, will block dispatch.

Use a dedicated config.toml with model, model_provider and one matching model_providers entry containing name, base_url (`http://127.0.0.1:PORT/v1`), wire_api (`responses`) and optionally the native experimental_bearer_token. Do not reuse a general account. Start with `anyswarm swarm start --auth-mode gateway --provider local --permission read-only --goal "Run node --test" --time-ms 60000` if the configured provider is local. Use workspace-write for edits. The same environment applies to swarm mcp and SDK localCodexProfile with a matching prepared workspace. Keep it set for subsequent clients. Unsupported configurations fail closed. A launch receipt precedes member admission. Check inspect for member failure.

Shell access includes the client's minimal Linux runtime and the exact Node and Codex binaries. The trusted Host and app-server retain account access. Known path prefixes are projected in model requests. Project contents and encoded tool output can still disclose private information. Unset the variable only when intentionally returning to the original broader local mode.
