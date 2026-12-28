# Independent Research public-rule reference

The source is Anthropic's [multi-agent Research account](https://www.anthropic.com/research/multi-agent-research-system),
particularly “Architecture overview for Research” and “Prompt engineering and
evaluations for research agents”. The exact fetched document hash and timestamp
are recorded in `sources.json` and the integration source lock.

The public description supports a Lead saving a plan externally, distinct
research contexts, simultaneous tool use, iterative evidence-driven direction
and independent CitationAgent attribution. It does not publish the complete
prompts, source code, exact concurrency implementation or universal stopping
threshold. This oracle states an executable set of public invariants through
local controlled policies. It does not reproduce private original internals.

`../R.py` reads one common input packet. `rules.py` contains no candidate or SDK
imports. Candidate client, Host, child authorization and model-input evidence
must be collected separately. There are 11 vectors and nine explicit incorrect
outcomes across R01–R07.

- R01 writes an observable plan to a real memory file, discards its in-memory
  copy and reloads it. Only the public plan artifact is inspected.
- R02 builds tasks from the input question, perspectives and sources and keeps
  worker findings separated. The task template is a local fixture.
- R03 starts an owned threaded HTTP retrieval service. Separate HTTP requests
  carry actor identities. Every request arrives before any response is released.
  Raw monotonic intervals prove overlap. Two vectors cover different workers and
  concurrent queries by one worker. Server threads and sockets are closed.
- R04 uses the same filenames and question across agreeing, conflicting and
  blind-swapped source paragraphs. A local controlled Lead compares the years
  in actual returned content. Its authority delegation happens after both reads.
  This policy is one permitted evidence response. It is not a mandatory original
  threshold or a restriction on real model strategy.
- R05 independently scans document paragraphs for an explicit claim string.
  It repairs one unsupported reference, retains a supported citation and flags
  a claim with no supporting paragraph. Exact substring support is a local
  predicate and does not establish general semantic entailment.
- R06 is local allocation integrity. Five invalid recipients cannot consume the
  document, after which the authorized child can receive it. The public Research
  architecture does not promise exclusive ownership of a document.
- R07 leaves mandatory evidence missing when a retrieval fails, records the
  worker error and produces uncertainty. A valid real Lead could instead
  reassign the work and gather the missing evidence.

The suite's local documents are written for the fixture. No web search outcome,
private chain of thought, or external model output is injected as a supposed
original observation.

R07 also includes a fully supported answer, a failure by the assigned investigator
and an unsupported completeness claim. The verifier links the assigned worker
and its exact turn to the failure before shutdown. A replay that drops this
link must fail. The latter two controls expect a failed Run with no answer.
