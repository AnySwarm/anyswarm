# Parallel repository investigation

Ask a concrete question about a local repository and export an engineering
handoff or change-impact report. Three researchers inspect private copies of the
same captured input, publish source references to an in-process Board, and review
one another's findings. A fourth Agent integrates their work into `report.md`.

The complete collaboration policy is in `harness.ts`. The example uses public
`@anyswarm/core` APIs, one Runtime, and the same Harness definition for the CLI,
SDK and JSONL RPC. It has no mid-run questions or external business Services.

## Run your own repository question

Use a candidate archive built from this checkout to export these sources.
Follow [SDK preparation](../README.md#run-an-example-from-its-directory).
For an already published version, use that package's bundled documentation.
Prepare its Worker and OpenSandbox connection with `anyswarm setup`. You also
need a model endpoint reachable from the host and credentials for that endpoint;
setup's Sandbox selection does not configure your model account.

```sh
anyswarm eject parallel-swarm --dir ./my-swarm
cd ./my-swarm
npm install

export ANYSWARM_MODEL_URL='https://your-provider.example/v1/responses'
export ANYSWARM_MODEL_ID='your-model'
# If required by your provider, set ANYSWARM_MODEL_TOKEN in your environment.

npm start -- \
  --cwd /absolute/path/to/your-project \
  --prompt 'Prepare an engineering handoff for this repository: identify the relevant entry points, configuration, main data flow and existing tests. Cite source paths and line numbers. Separate established facts from inferences and checks still needed.' \
  --output-dir /absolute/path/to/runs
```

Replace the question with your actual concern, for example: “We plan to change
how configuration is loaded; which modules and existing tests are involved, and
what still needs to be checked?” No Git diff or known repository defect is needed.
From this source directory the equivalent entry is
`anyswarm run ./harness.ts --cwd /absolute/path/to/your-project --prompt '…'`.
The exported package's `npm start` runs that same editable source.

Use `anyswarm trace --root /absolute/path/to/runs --open` to inspect the Run.
The final result's `artifacts` entry with `kind: "report"` names the actual
Markdown file. `result.detail.board` contains the findings, authenticated author
IDs, rounds, citations and checked source excerpts. The Runtime also exports the
Board's Service state. The original close receipt remains in `cleanup.receipt`.

Each Agent receives the captured project files selected by the SDK's file policy.
The host does not copy changes back to your repository. Researchers cannot write
their copies. The synthesizer can write its private copy and only `report.md` is
requested for collection. Changes made to your local project after input capture
are not part of this Run.

## Configuration and budgets

`harness.ts` uses `context.configuration` when supplied, including a CLI
`--config ./my-config.ts` module. That object is the complete configuration;
otherwise the Harness loads its own visible `config.ts`. It does not depend on a
configuration file from another example.

The default configuration resolves the saved setup connection and executor for
the selected endpoint. Common `ANYSWARM_*` model/executor variables override
`ANYSWARM_PARALLEL_SWARM_*` variables; the saved executor is the next fallback,
then Pi. Worker image and Sandbox connection overrides use the SDK's
`resolveSandboxConnection({}, 'PARALLEL_SWARM')` rules. A configured or saved
image is preserved; otherwise `workerImageFor(executor)` selects it.

| Setting | Default behavior |
| --- | --- |
| `ANYSWARM_MODEL_URL` | Required model endpoint; scoped fallback is `ANYSWARM_PARALLEL_SWARM_MODEL_URL`. |
| `ANYSWARM_MODEL_ID`, `ANYSWARM_MODEL_PROVIDER` | Pi defaults to `gpt-5-mini` / `openai`; choose a model your provider supports. Codex requires an explicit model ID. |
| `ANYSWARM_MODEL_TOKEN` | Optional bearer token; keep it in the environment. |
| `ANYSWARM_EXECUTOR` | `pi` or `codex`; otherwise inherit setup's executor. |
| `ANYSWARM_MODEL_PROTOCOL` | `responses`; Pi also accepts `chat-completions`. Codex requires Responses. |
| `ANYSWARM_CONTEXT_WINDOW` | Optional explicit model context limit, at least 2,048 tokens. |
| `model`, `models` in a config module | Select a model alias and its complete public SDK model configuration. |
| `turnTimeoutMs`, `closeTimeoutMs` | 120 seconds for each owned Agent input and 60 seconds for close/reconciliation. All waits must be finite positive integers. |

When `ANYSWARM_CONTEXT_WINDOW` supplies capabilities for a custom model, the
default profile declares `reasoning: false`. If your Responses endpoint returns
reasoning items, set `models.default.capabilities.reasoning` to `true` in the
exported `config.ts` or in the full configuration you pass with `--config`.
Keep the context window and output limit appropriate for the selected model.
Otherwise the gateway can return `unsupported_responses_request` when the
executor includes a reasoning item in a subsequent request.

The example retains three researchers, two rounds, one synthesizer and a maximum
of four live Agents. Pi's default output cap is 2,048 tokens per model response;
Codex preserves executor output parameters. These bounds are configuration,
not a runtime or cost promise. Adjust the visible config to suit the question
and your authorized provider budget.

## What the host checks

1. Each of the three researchers publishes at least one first-round finding.
2. Every finding includes 1–8 source references. Each reference has a relative
   `path`, 1-based `startLine` / `endLine`, and exact `excerpt` from the captured
   input. Ranges contain 1–40 lines, excerpts are nonblank and at most 4,096 bytes,
   and the final line separator is omitted. CRLF is normalized to LF for checking.
3. Each researcher publishes a new second-round review citing a first-round
   finding by another author. The host assigns the round; clients cannot submit
   an author or round override. Unknown citations and self-only reviews fail.
4. The synthesizer's required `report.md` is exported, readable as UTF-8 and
   nonblank, within the 1 MiB collection limit. If the input already contained
   `report.md`, an unchanged copy does not pass this export check.

`acceptance.status: "verified"` applies only to the listed collaboration and
export checks; `acceptance.semanticCorrectness` remains `"not-run"`. Source
locations matching the input do not prove that an excerpt supports a conclusion,
that reviews are useful, or that a report is complete. The host does not execute
project tests or validate Markdown citations against the Board. Read the report
and its evidence before using its recommendations.

Incomplete contributions stop the workflow before synthesis. Invalid evidence
is rejected by the Board without publication. A confirmed bad report is a
business verification failure, separate from resource cleanup. Unconfirmed
collection stays `export.status: "pending"` and retains the SDK receipt; it is
not reported as a confirmed missing file. Cleanup can remain pending even when
the report has already been exported and checked. Cancellation and Runtime
initialization errors retain the existing Harness result classification.

## Source and validation

| File | What to change |
| --- | --- |
| `harness.ts` | Research focus, prompts, rounds, Profiles, input handling and completion checks. |
| `config.ts` | Connections, executor/model selection, time limits and file policy. |
| `board.ts` | Source evidence checks, contribution accounting and review rules. |
| `board-service.ts` | Public Service schemas and authenticated caller mapping. |
| `report.ts` | Export verification, independently of close/cleanup classification. |
| `AGENTS.md` | Guidance for a Coding Agent editing this exported Harness. |

Repository tests exercise the Board and report failure cases, and run the real
HarnessSession/Runtime/Service Bridge with a controlled local transport. They
establish contract behavior, not model quality or compatibility with a particular
live model. A new paid model or Docker-based run is not implied by these tests;
record real-run evidence separately with its SDK, model, input and limitations.
