# Subagents: a repository handoff with delegated investigation

Give Root a real local repository and an engineering question. It can delegate
independent reading to named children in private Sandboxes, receive their
findings through the host collaboration Service, and integrate the result.
The same general Harness supports other tasks; it does not hardcode a team size
or a report format.

## Run on your repository

Install the candidate built from this checkout using
[SDK preparation](../README.md#run-an-example-from-its-directory) and complete
`anyswarm setup`. Released packages retain their own bundled guides and source
layout. Set the host model route
(`ANYSWARM_MODEL_URL`, `ANYSWARM_MODEL_ID` and, when needed,
`ANYSWARM_MODEL_TOKEN`). The model must support tool calls and the selected
executor's protocol. Setup supplies the saved Sandbox connection and executor;
an explicit environment setting takes precedence. No separate collaboration
server, Git forge, database or chat service is required.

```sh
anyswarm --harness subagents \
  --cwd /absolute/path/to/repository \
  --prompt 'Prepare an engineering handoff for this repository. Delegate entry points, running and configuration to one child, and modules, data flow and tests to another. Review their findings against the source and integrate report.md. Cite relative file paths and line ranges for important claims. Separate observed facts, inferences and checks not performed. Only produce the report; do not modify project source.' \
  --output-dir /absolute/path/to/runs

anyswarm trace --root /absolute/path/to/runs --open
```

This asks for two child contributions because the question has two useful
investigation areas. Root chooses how to delegate through its normal tools.
For a change investigation, replace the prompt with the actual planned change,
the behavior that must remain compatible, and the questions you need answered.
A Git diff or a specially prepared repository is not required.

### Input, output and checks

- The host captures a fixed input tree and records its paths, modes and SHA-256
  values in `initial-files.json`. Root and children receive private copies of
  that tree. Subsequent local edits are not synchronized into this Run.
- Child work is communicated through messages. A child-written file is not
  automatically present in Root's directory. Root must write `report.md` in its
  own directory for this task.
- The default project entry requires collection of Root's tree, excluding Git,
  with a 16 MiB limit. Read the actual artifact paths in `project-run.json` or
  the Trace Viewer; `report.md` is inside Root's exported `artifacts/files/`
  directory. Export does not overwrite the user's local repository.
- Agent completion, required file export, business acceptance and cleanup are
  separate. The generic Harness returns **`acceptance: not-run`**. It does not
  automatically prove source citations, architectural explanations or test
  claims. Compare the report with the captured source and the child records.
- A required export that cannot be confirmed or a Sandbox that cannot be
  released stays pending in its original receipt. A final Root reply is not
  proof that cleanup completed.

The default limits are four live Agents including Root, depth three, 120 seconds
of work and a separate 30-second close allowance. These are limits, not a promise
that every repository can be investigated in that time. Use a focused directory
or increase the explicit configuration budget for a larger investigation.

## Export and customize the full source

Use the same candidate CLI prepared above. Its `eject` command exports this
use case and its matching SDK archive. When reproducing an already published
version, follow the documentation shipped with that version.

```sh
anyswarm eject subagents --dir ./my-subagents
cd my-subagents
npm install
npm start -- --cwd /absolute/path/to/repository \
  --prompt 'Investigate the impact of changing our configuration loading order. Delegate independent checks, cite the source and write report.md.' \
  --output-dir /absolute/path/to/runs
```

Read the exported `AGENTS.md` with your Coding Agent. All collaboration source is
local and editable; the export does not call a hidden bundled application.
`anyswarm-source.json` and `.anyswarm-sdk/core.tgz` bind the source to the SDK
candidate that exported it. Run the local `npm start` after installing that
archive, including when moving the project to another machine.

For a report-only investigation, append `--config ./handoff-config.ts` to the
exported project's command. The included configuration sets 360 seconds of work, 70 seconds per model
request and 60 seconds for close. It limits the team to Root and two direct children and
requires a `report.md` of up to 1 MiB. The report's source claims remain subject
to review. To change the budgets, edit that file. `--config` loads a complete
configuration rather than merging arbitrary partial objects.

[Recorded VM run](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753)

| File | Responsibility |
| --- | --- |
| `project.ts` | Public Harness, captured input, user input controls, lifecycle and result projection. |
| `business.ts` | One Runtime, Root/child Profiles, Service registration and final collection. |
| `config.ts`, `model.ts` | Sandbox connection, model route, executor, image, capacity and deadlines. |
| `handoff-config.ts` | Reproducible repository handoff budgets and required report collection. |
| `harness/controller.ts` | Named members, parent relationships, messaging, follow-up, waits and bounded close. |
| `services/collaboration-service.ts` | Authenticated operations, authorization and observable collaboration state. |
| `prompts/prompts.ts` | Root and child instructions; no prewritten answer to the user's task. |
| `main.ts` | Direct host demonstration for embedding and explicit interactive clients. |

Common `ANYSWARM_MODEL_*`, `ANYSWARM_EXECUTOR` and connection settings take
precedence over the corresponding `ANYSWARM_SUBAGENTS_*` fallbacks. Without an
explicit image, `workerImageFor(executor)` selects the matching Worker. Codex
requires Responses and an explicit model ID and uses `fork_turns: none`; Pi also supports
copying parent context and a streaming Chat Completions endpoint via
`ANYSWARM_MODEL_PROTOCOL=chat-completions`. Files remain private in either case.

## Advanced host and session example

`main.ts` demonstrates direct hosting. From the exported project after
`npm install`, run:

```sh
npm exec -- anyswarm run ./main.ts ./config.ts 'Investigate the supplied question'
```

This direct script seeds `config.files`; it does not automatically capture a
repository from `--cwd`. Use the project entry (`npm start`) or the built-in
`--harness subagents` command for the captured repository task above.

Its optional `--interactive` mode keeps the same Root available after a reply.
The host accepts a follow-up line, `/status` and `/exit`; EOF and cancellation
close the team. This direct host demonstration is separate from the foreground
task CLI. Use the SDK or JSONL RPC for a client that needs questions or ongoing
Run controls.

The exported `createSubagentsHarness` handle provides `input`, `status`,
`onReply`, `lastReply`, `waitForReply` and `close`. Check admission and execution
separately; for repeated inputs pass the preceding reply sequence in
`waitForReply({ after, signal })`. Bound work with a signal and close in
`finally`, preserving the full receipt. Service member paths such as
`/root/reviewer` are human-readable addresses, separate from the Runtime IDs.

## Verification and remaining acceptance

Package tests verify public imports, complete source export, editable local
entry points and configuration failure before allocation. The collaboration
tests verify caller identities, named members, message/follow-up semantics,
cancellation, collection and pending cleanup using controlled backends.

To accept changes to the repository-handoff recipe, run it
on a real repository, inspect at least two actual child contributions and Root's
report, check its citations, then change the question or input directory and
repeat. Record model/executor, input identity, output paths and cleanup. These
runs are not replaced by fixtures or by the older
[ProgramBench experiment](https://github.com/AnySwarm/anyswarm/blob/207be6356c16e5fb60c4b3c5b236d7a98383f991/docs/experiments/EXP-20261125-10-issue199-fd.md).
