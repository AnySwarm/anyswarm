---
title: Live work examples and historical regression
description: Reproduce a real cleanup defect and adapt the same bounded entry point
section: GETTING STARTED
order: 3
---

All examples use the [candidate live entry point](live-swarm.md), shared current project and finite user-approved budget. They prescribe no member roles. Keep the initial dirty baseline, check results and unresolved work; never commit automatically.

A real historical regression is the one-shot `EBUSY` cleanup failure before the #424 repair. This differs from the two intentionally injected timeout defects in T12. On source `fee0e022692f1285505d9ff9689722aa3744997f`, the identical independent tests leave cleanup pending after the filesystem recovers. On repaired `b44e8b27fc89f5d02f3627222e6c6694647b958f`, both private-directory and writer-directory retries release successfully. The test file SHA-256 is `f498c412c0de645caef1bac7321bd7a028c8f80e2d904089b9ee87a336b11ef8`.

| Source | One-shot private cleanup fault | One-shot writer cleanup fault |
| --- | --- | --- |
| Historical fee0e022 | pending, fails expected released | pending, fails expected released |
| Repaired b44e8b27 | released | released |

For each revision use a **disposable** archived checkout, copy only the independent test from the repaired revision, install/build, then run the same command. This historical reproduction uses fault injection and real filesystem cleanup; it is not evidence of a live model repair.

```sh
git show b44e8b27:test/cutover/workspace/host.test.ts > /path/to/disposable/test/cutover/workspace/host.test.ts
cd /path/to/disposable
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test --test-name-pattern 'retry EBUSY' dist/test/cutover/workspace/host.test.js
```

For a human walkthrough, open the disposable historical checkout in Codex and explain the failure once. Ask the current conversation to transfer: “Repair the transient cleanup retry defect shown by the two pinned EBUSY tests. Preserve my edits and the checker; no commits. Reproduce first, repair source, rerun both and report writer/resource state.” Start the bounded team from that conversation, exit/reconnect, redirect scope with the observed revision, then rerun the pinned checks independently. A successful native turn does not replace that final check. Real signed-in walkthrough acceptance remains R10 and is recorded separately from the historical reproduction.

Shorter goals use the same `anyswarm swarm start --goal '...' --time-ms ...` interface:

| Work | Goal and evidence |
| --- | --- |
| Build | “Build the current package and reproduce the failing example. Preserve my dirty files. Record exact commands, exit codes and remaining failures.” Choose a sufficient `--turn-ms`; cancel once and check descendants stopped. |
| Research | “Answer the agreed question using primary sources. Keep source URLs, access dates and uncertainties in the project; stop at a blocker.” Allow network only through an explicitly approved deployment; default local login disables it. |
| Optimization | “Improve the agreed hot path against this fixed baseline and checker. Keep raw timings, machine limits and correctness regressions; do not infer causal speedups from one run.” Budget tests explicitly. |
| Repair | “Reproduce the pinned SDK timeout regressions, repair source and independently rebuild.” Reuse the T12 source fixture and checker without editing acceptance. |

Continued work needs new evidence **and remaining work**. In the ordinary evidence file, a Remaining section can mention a peer by name; a Blockers section pauses work. Reported completion requests owner verification. An owner-approved deployment may export a bounded `review({directory,members,phase,signal,inputSha256})` checker, returning named check exit codes, `verified/blocked/remaining` and selected follow-up recipients. The Program completes normally only on independently successful, stable-input verification. No model-provided evidence command is executed by the owner. The final handoff includes a real `git diff --check` result and any trusted task checks; unknown or stale checks remain explicit.
