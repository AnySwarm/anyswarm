---
title: Build a parallel Swarm Harness
description: Three researchers inspect a real repository, review source-backed findings, and hand off to a synthesizer that exports report.md.
section: TUTORIALS
order: 10
---

This second SDK lesson adds parallel work and peer review to the [First Harness](first-harness.md). Three researchers inspect private copies of a real repository, publish findings to a host Board, and review one another's work. A fourth Agent synthesizes the result into `report.md`. The team shares one Runtime and does not ask mid-run questions.

## Install the complete source project

**Use the current source candidate, not stable `0.5.2`, for this revised tutorial.** Follow [First Harness setup](first-harness.md#1-pick-the-matching-source-package) to build/install the matching package and prepare its Worker and model connection. The new eject target, configuration and evidence checks are part of that candidate.

```bash
anyswarm eject parallel-swarm --dir ./my-harness
cd ./my-harness
npm install
```

The export includes the [Harness](../../examples/parallel-swarm/harness.ts), [configuration](../../examples/parallel-swarm/config.ts), [Board](../../examples/parallel-swarm/board.ts), [Service adapter](../../examples/parallel-swarm/board-service.ts), [report check](../../examples/parallel-swarm/report.ts), [README](../../examples/parallel-swarm/README.md) and [author AGENTS.md](../../examples/parallel-swarm/AGENTS.md). Its generated package manifest pins the exact bundled SDK archive. Individual source downloads reflect this site's source build; they are not a standalone dependency installation.

## Ask a question about your repository

Keep the model environment from the first lesson, or set `ANYSWARM_MODEL_URL`, `ANYSWARM_MODEL_ID` and any required `ANYSWARM_MODEL_TOKEN`. The configuration inherits the saved setup connection, executor and image. It defaults to Responses; Pi can also use Chat Completions, while Codex requires Responses and an explicit supported model ID.

```bash
npm start -- --cwd /absolute/path/to/your-repository \
  --prompt 'Prepare an engineering handoff for this repository: identify entry points, configuration, main data flow and existing tests. Cite source paths and line numbers. Separate established facts from inferences and checks still needed.' \
  --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

Use a real question, such as which modules and tests would be affected by a planned configuration change. No known defect, artificial fixture or existing Git diff is required. `--cwd` selects the initial captured files. Researchers receive read-only private copies; the synthesizer writes in its own copy. The host exports only the requested report and never applies those edits to the input directory.

`--config ./my-config.ts` supplies a complete explicit configuration; otherwise the Harness reads its own `config.ts`. Common `ANYSWARM_*` model/executor settings take precedence over `ANYSWARM_PARALLEL_SWARM_*`. Default input waits are bounded at 120 seconds per turn and close at 60 seconds; these are limits, not a promise of duration or cost.

If your custom Responses endpoint returns reasoning items and you set `ANYSWARM_CONTEXT_WINDOW`, declare `models.default.capabilities.reasoning: true` in `config.ts` or your explicit config. The default capability profile sets it to `false`, which can cause `unsupported_responses_request` when the executor sends the reasoning history in a later request. [Model settings](../../examples/parallel-swarm/README.md#configuration-and-budgets)

## Two rounds and a synthesis

| Stage | Agent work | Host check |
| --- | --- | --- |
| Research | Three researchers inspect distinct aspects and publish source-backed findings. | Each researcher contributes a first-round finding. The host authenticates the author and checks paths, line ranges and exact excerpts against captured input. |
| Peer review | The same researchers read peers' findings and publish new reviews. | Each researcher adds a second-round finding citing a first-round finding by another author. Existing publications and self-only citations do not satisfy this step. |
| Synthesis | Researchers stop; a synthesizer reads the Board and writes `report.md`. | Required export is readable UTF-8, nonblank and within the 1 MiB limit. An unchanged input `report.md` does not pass. |

The Board owns round and author identity; Agents cannot override them. Distinct Agents run concurrently within each round, while the Harness waits for all required contributions before continuing. `runInput` reserves each Agent's input during its bounded turn. Cancellation, uncertain execution, export and cleanup retain separate outcomes.

## Read the result precisely

The final `artifacts` entry with `kind: "report"` gives the actual exported path. `result.detail.board` and the exported Board Service state preserve authors, rounds, citations and source excerpts. The original close receipt remains available in `cleanup.receipt`.

`acceptance.status: "verified"` is scoped to participant contributions, cross-author reviews, Board source references and report export. **`acceptance.semanticCorrectness` remains `"not-run"`.** Matching an excerpt does not prove the conclusion follows from it. The host does not run repository tests or validate every report citation against the Board. Read the report, disagreements and open questions before adopting its recommendations.

A failed contribution check stops synthesis. Missing or bad report bytes are a business verification failure; unconfirmed collection remains pending. Cleanup can remain pending even after verified export. Repository contract tests use controlled responses and transport; real-model performance must be recorded separately.

<span id="coding-agent-prompt"></span>

## Copy Prompt for Claude Code / Codex / Cursor

Use the same prompt as the repository README. It directs your coding agent to the exported project's consumer guide and installed types, not AnySwarm's maintainer instructions.

```text
Help me adapt AnySwarm to my workflow. First confirm that the installed source candidate supports `anyswarm eject parallel-swarm --dir ./my-harness`; do not assume stable 0.5.2 has this target. Export it if ./my-harness does not already exist. Read ./my-harness/AGENTS.md and README.md, then the installed @anyswarm/core types. Ask me for the business objective, input directory, and acceptance criteria if they are missing. Modify the exported Harness using public SDK APIs, one Runtime for the team, private Agent workspaces, and host Services for shared state. Keep report export, evidence checks, timeouts, and cleanup explicit. Run the available local checks, then explain how to run it and what those checks do and do not verify. Do not overwrite my source project or start a paid model run without my approval.
```

Continue with [Services](services.md) for shared state and permissions, [Runtime](runtime.md) for execution and cleanup, or [the example catalog](harnesses/index.md) for other collaboration policies.
