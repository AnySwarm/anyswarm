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

Pass the returned Trial to the existing deployment runner. Backend, model, effort, credentials, execution environment and duration belong to that deployment. Constructing a Trial performs no inference. The live workload has four available identities: Lead, independent investigator profiles and a separate CitationAgent. Lead sees a source catalog, generates objectives, boundaries, tools and return formats, then writes assignments. Researchers retrieve only their own assigned sources and publish supported excerpts. A changed finding can wake Lead; disagreement may lead to a further assignment. The CitationAgent separately receives the draft, can inspect all originals, and freezes a per-claim audit. Lead can deliver only after that audit. The serialized policy routes eligible work and preserves task context; they do not produce findings or draft claims.

The controlled driver records real Host operations and exported Records. Its parallel retrieval adapter releases responses only after every request arrives, retaining actual request/response interval observations for both distinct investigators and concurrent queries from one investigator. Rotation discards conversational context while reloading external plan state. Failed retrieval is an actual tool result, and unsupported completion remains uncertain.

R06 is a local restricted-allocation rule: malformed receipts, unknown IDs, another issuer's child, Lead and revoked children must not reserve a document. The historical regression separately executes the original corrected R2 application using the sanitized serialized receipt shape from the original incident. That regression intentionally leaves R2 incomplete and verifies failure and resource release; it does not manufacture a successful research result.

Run the fidelity R group through the repository CLI after building. Focused tests are `research-memory.test.ts`, `research-live.test.ts` and `research-history.test.ts` under `test/cutover/fidelity/`. Raw model requests, transcripts and candidate records belong only in ignored experiment directories. Engineering observations and paid live-model observations are separate evidence layers.

`requiredSources` opts a workload into coverage verification. Lead's `submit` then carries `missingSources` alongside factual `claims`. On `finish`, the application compares that acknowledgement with required sources lacking independently published findings. An omitted or invented gap rejects with `MISSING_EVIDENCE`. Accepted delivery renders the frozen citation audit and adds `[uncertain] Missing required sources: ...` whenever coverage is incomplete. A caller-supplied final answer must equal this rendering; unsupported completeness is rejected with `AUDIT_MISMATCH`. A fresh submit increments a draft version, so even identical claims require a fresh CitationAgent turn after revision. Existing workloads without `requiredSources` retain their prior final-answer shape.

R07 exercises this actual four-seat Program, not a conclusion inferred by its driver. The missing-source and complete-source controls execute Lead planning and assignment, independent retrieval/publication, Lead submission, CitationAgent inspection/audit and Lead finish. The event compared with the independent Python oracle is the Host's delivered result. Separate vectors inject an investigator failure and an actual unsupported final answer: both must end as failed runs with no delivered answer. They do not count as successful degraded delivery. Negative controls also erase the uncertainty, bypass citation or turn a rejected final answer into success, and must fail the witness. R03's attached retrieval fixture proves asynchronous overlap; the live owned-source lookup is synchronous and does not make that claim.

Both entry points use `researchMedium` and one transaction model. Every managed write runs on an isolated workspace draft, persists its snapshot through the real writable transaction, then stages replacement of the in-memory mirror with `managedState`. Only COMMIT publishes that replacement. A post-`put` fault must leave the prior public workspace intact; the public port can retry the same request after confirmed `UNAVAILABLE` rollback and replay without duplicating the committed change. Rejected business operations preserve domain state. This mirror supports one running Program; restart reconstruction and cross-process sharing are not implemented here.

Both entry points declare `research` with `defineMedium` and execute on the existing Host through `definePolicy`. Each role projects its original native tool list, including its own descriptions and input schemas; the declaration does not flatten tools across roles. Controlled script grants remain broader for the fidelity driver, while the controlled Lead native session receives exactly plan, memory, rotate, assign and findings. A granted script operation does not implicitly become a model tool. The controlled variant starts its fixed initial membership with role access and, unless `autoFinish: false`, finishes after those initial turns settle. Optional attached retrieval remains separately granted; source lookup in the live Medium stays synchronous. External controlled continuations use the returned `activateMember` operation.

The live policy initially activates only Lead. Committed domain changes and exact successful turn completion trigger a recheck of uncompleted assignments, draft version and audited version. Conditional inputs use per-member keys and skip busy members; their eventual completion rechecks the current domain state. An unchanged state does not cause another turn. The policy never consumes diagnostic watch cursors. Failure, cancellation, refused admission and unknown execution use the Host's reliable control path and fail explicitly by default.

Successful `finish` records the authenticated calling activation ID as `workspace.finalTurn` in the same transaction as the frozen audited result. Only settlement of that exact Lead turn can deliver the Run result; an older terminal event cannot close a later answer. A new submitted draft clears the audit, final result and final turn. The focused slow-observer test retains an independent stale Handle watch and requires a real GAP while the same research path still delivers successfully. It no longer delays policy startup or uses diagnostic recovery for scheduling.

Additional focused checks are `research-failure.test.ts`, `research-guards.test.ts`, `research-transaction.test.ts` and `research-lifecycle.test.ts`. These are controlled engineering probes with no model or external provider calls.
