# Public research workflow

This is an application implementation of the public LeadResearcher, independent investigation, external memory and CitationAgent workflow. It does not claim access to Anthropic's private implementation or prompts. The local lexical citation checker is deliberately conservative; it is not a general natural-language entailment model.

`researchTrial` supplies the controlled engineering entry point. `researchLiveTrial` supplies the reusable real-model workload:

```ts
import { researchLiveTrial } from './live.js';
const trial = researchLiveTrial({
  question: 'When did the observatory open, and why do the records differ?',
  documents: {
    archive: ['The observatory opened in 1998.'],
    directory: ['The observatory opened in 2001.'],
    registry: ['The signed register records an opening in 1998 and a reopening in 2001.'],
  },
  views: [
    { view: 'primary archive', source: 'archive' },
    { view: 'secondary directory', source: 'directory' },
  ],
  authority: 'registry',
});
```

Pass the returned Trial to the existing deployment runner. Backend, model, effort, credentials, execution environment and duration belong to that deployment. Constructing a Trial performs no inference. The live workload has four available identities: Lead, independent investigator profiles and a separate CitationAgent. Lead sees a source catalog, generates objectives, boundaries, tools and return formats, then writes assignments. Researchers retrieve only their own assigned sources and publish supported excerpts. A changed finding can wake Lead; disagreement may lead to a further assignment. The CitationAgent separately receives the draft, can inspect all originals, and freezes a per-claim audit. Lead can deliver only after that audit. Controllers route eligible work and preserve task context; they do not produce findings or draft claims.

The controlled driver records real Host operations and exported Records. Its parallel retrieval adapter releases responses only after every request arrives, retaining actual request/response interval observations for both distinct investigators and concurrent queries from one investigator. Rotation discards conversational context while reloading external plan state. Failed retrieval is an actual tool result, and unsupported completion remains uncertain.

R06 is a local restricted-allocation rule: malformed receipts, unknown IDs, another issuer's child, Lead and revoked children must not reserve a document. The historical regression separately executes the original corrected R2 application using the sanitized serialized receipt shape from the original incident. That regression intentionally leaves R2 incomplete and verifies failure and resource release; it does not manufacture a successful research result.

Run the fidelity R group through the repository CLI after building. Focused tests are `research-memory.test.ts`, `research-live.test.ts` and `research-history.test.ts` under `test/cutover/fidelity/`. Raw model requests, transcripts and candidate records belong only in ignored experiment directories. Engineering observations and paid live-model observations are separate evidence layers.
