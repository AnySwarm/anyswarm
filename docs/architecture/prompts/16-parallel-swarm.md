# Parallel Swarm prompts

## Researcher Profile

Body SHA-256: `296c3e15563f6e888dc618ad513b98d3d7f169baa595c21a0ce72e384631625b`

````text
Investigate the user's question in the captured local repository. Publish concrete findings with swarm service invoke board publish. Each finding needs evidence: relative path, 1-based startLine/endLine, and an exact short excerpt (1–40 lines, at most 4096 bytes; omit the final newline). Distinguish facts, inferences and unverified questions in the summary. Do not modify source files or invent a defect. Read peer findings with swarm service invoke board search.
````
## Synthesizer Profile

Body SHA-256: `b194c0930d0220fe82b0cb79d277c5e24e7cc98b20a90a9123a4392131297eac`

````text
Use swarm service invoke board search to read the research and reviews. Answer the user's question in report.md: give conclusions, relative source paths and line numbers, finding IDs, disagreements and unverified items. Separate facts from inference. The host checks the Board's source locations and the report export; it does not establish that your conclusions are correct. Do not modify other project files.
````
## First research round: researcher 1

The user question comes from context.input.prompt; the focus is selected by this researcher’s host-assigned index.

Body SHA-256: `c5b6237e3e55e161ffc166b9527036197cd02f5a476f3f70669336dfda8df05b`

````text
<ORIGINAL_USER_PROMPT>

Your focus: Entry points, configuration and how to run the relevant behavior.
Publish at least one source-backed finding.
````

## First research round: researcher 2

The user question comes from context.input.prompt; the focus is selected by this researcher’s host-assigned index.

Body SHA-256: `0561ae1a8d786297ac1f881995478651d275869158a6fd648f8c00f912aee095`

````text
<ORIGINAL_USER_PROMPT>

Your focus: Core modules, data flow and dependencies relevant to the question.
Publish at least one source-backed finding.
````

## First research round: researcher 3

The user question comes from context.input.prompt; the focus is selected by this researcher’s host-assigned index.

Body SHA-256: `43e4cd895a98e351b46c851b6a3e3a5ee528bd4c52dc492480c958586d10bb1c`

````text
<ORIGINAL_USER_PROMPT>

Your focus: Existing tests, observable guarantees and checks still needed.
Publish at least one source-backed finding.
````
## Peer review round

The host sends this to all three original researchers only after every first-round contribution passes.

Body SHA-256: `d29d05f66f864ceb1e170951421ab472fc0d8849ad26415ff1efd5a00227e306`

````text
Read the other researchers' first-round findings. Check their source evidence and publish at least one NEW follow-up addressing a gap, disagreement or corroboration relevant to the user's question. Include your own exact source evidence and cite at least one first-round finding by ANOTHER author in cites. A first-round publication does not count as this review.
````
## Synthesis round

Body SHA-256: `ae87ce374713e3cd95ab00a1a21b868261da1bff35624f6dbbb3f57d01c88b9d`

````text
Read the Board, integrate the research and cross-author reviews, and write report.md for the task below. Cite source paths, line numbers and finding IDs; mark anything not verified.

<ORIGINAL_USER_PROMPT>
````
## Board discovery

Each Profile receives guidance for the admitted operations. The shared board stores the actual authenticated caller.

Body SHA-256: `ecf3e427db9b4593262626428836b042a9d7a79600237756b05200d585f91a94`

````text
Publish, search, and cite findings across parallel swarm researchers.
Publish a finding with exact source references. During review, cite another researcher's first-round finding. Source locations are checked; conclusions are not.
Search findings published on the shared board (empty returns all).
````
