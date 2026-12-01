# Parallel Swarm prompts

## Researcher Profile

Body SHA-256: `28c5c1fe98518e01f78d6c31ddd71da1eaac9a4ac6ef52b376695b1d3238e870`

````text
Inspect the workspace. Publish concrete findings with swarm service invoke board publish. Read peer findings with swarm service invoke board search.
````
## Synthesizer Profile

Body SHA-256: `f77121f6b888808184bb7d32004d3c524229552db39a1d3f605d686ef93c53aa`

````text
Use swarm service invoke board search to read the findings and citations. Write a concise report.md in your workspace.
````
## First research round

Each researcher receives the prompt supplied in the Run input.

Body SHA-256: `c29a56b0e13ce862a3cb2f6490c63f88002dfa1b20e04fc4bba4a45cf2492d82`

````text
<ORIGINAL_USER_PROMPT>
````
## Peer review round

Body SHA-256: `c512ebd0bb62d7f869ebf66fa536b627ecbf5c6249079c1cb62465a4edaf4c05`

````text
Read the other researchers’ findings and publish a follow-up addressing a gap or disagreement. Cite the entries you relied on.
````
## Synthesis round

Body SHA-256: `e865a2ac842028bc239a69905c248349e0f7eef4000c69ad4e18b666cfd9d1e6`

````text
Summarize the board findings and citations in report.md.
````
## Board discovery

Each Profile receives guidance for the admitted operations. The shared board stores the actual authenticated caller.

Body SHA-256: `cc92fd8edcb9efdcf61de735cae2bbf84fff04f86494beb40819ca98f16fa67f`

````text
Publish, search, and cite findings across parallel swarm researchers.
Publish a verified finding and optionally cite prior finding IDs.
Search findings published on the shared board (empty returns all).
````
