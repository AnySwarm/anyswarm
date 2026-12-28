# Independent ScaleMAS public-rule reference

`../S.py` reads one JSON packet on stdin and writes one result packet. It imports
only the standard-library implementation in `rules.py`. It cannot load a
candidate Program, Medium or candidate output. The immutable paper is
[ScaleMAS v1](https://arxiv.org/html/2610.16120v1), sections 2.1–2.3, Table 6
and C.2. The [author walkthrough](https://zhentingqi.github.io/blogs/ScaleMAS/)
is a supporting source. Private snapshots, fetch timestamps and full hashes are
kept in the ignored `experiments/fidelity/public-sources/` input directory.
The integration lock records their reviewed identities.

The reference has 26 vectors over S01–S08 and 20 explicit incorrect outcomes.
The operations are determined by common input. Captured values are calculated
from state after those operations. Concurrent publication uses threads, a
barrier and a lock. S01 holds one actor open until another actor publishes and
searches, producing an observed activity order. Candidate-side native processes,
actual model requests and Host records require their own independent evidence.
This is an independent public-rule oracle and does not represent execution of
an unpublished ScaleMAS implementation.

## Declared choices

- Addresses are `m0`, `m1` and so on. Task resources have `resource:` addresses.
- For the local token budget, Unicode words and punctuation are tokens. Corpus
  retrieval uses lowercase Unicode words. Tests use normalized text. This
  token counter is explicit and is not claimed to equal a proprietary tokenizer.
- Search joins the sub-task, a newline and artifact. It uses positive
  `log(1 + (N - df + 0.5) / (df + 0.5))` IDF, BM25 `k1=1.5`, `b=0.75`, and
  one contribution per unique query term. The paper permits arbitrary relevance
  functions. Results for unspecified lexical choices are local agreement checks.
- Group steps are explicit events. Publication updates citation weights first.
  A step then applies exactly one multiplication by 0.98 to all current weights.
  Wall time alone does not constitute a step. Duplicate references are stored
  once and contribute one increase per citing message.
- A rationale must contain each address followed by a colon and a nonempty use
  statement. This is a structural guard. The reference does not infer that an
  alleged dependency is semantically true.
- Visits preserve requested order. Most-recent incoming references preserve
  publication order within the last eight. These serialization choices are
  exposed so another compatible implementation can identify the assumption.
- S08 feeds a controlled summary string to the history rule. It checks the
  summarization boundary, previous-summary input, last-three retention and
  1,024-token limit. It does not claim an LLM wrote that summary.

The fixed corpus in S05 consists of complete local paragraphs written for this
suite. The rank vector with externally supplied relevance values checks only
the formula. The corpus vector separately computes all BM25 values from text,
including irrelevant records, tied content and a citation effect. No benchmark
accuracy or paper-scale result is inferred.

The action-limit guard stops before dispatching a 251st action. A rejected
operation below the limit still consumes one action. Explicit attempts after
the limit return LIMIT without creating another tool action. Five independent
unittests also check the hand calculation, ranking, token boundary, atomic
reference rejection and this dispatch boundary.
