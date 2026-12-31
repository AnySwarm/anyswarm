# AutoResearch migration fixture

This disposable fixture demonstrates the proposed P1 shape using the current public SDK. Four deterministic local scripts act as two authors, one reviewer, and one selector. They publish C47 and C52, read the shared Medium, publish a redacted C47 counterexample, choose the highest **stored train** score, and export a Record for offline `history()` and `verify()`.

The values are a deliberately small, redacted reconstruction of the existing report. C47 train `56.900842` and official final `57.240707` are recorded. C52 train `56.839828` has no final run, represented by `null`. The only input retained is the report's summary of `100000 distinct keys, fixed start, stride 2^22`. No model, experiment, trajectory command, or official checker runs.

The four members are a method demonstration. In historical #387 run 02 the Host selected C47. The fixture's `selector` member is a reconstructed role that reads the stored scores and emits the same selection rule. It is not evidence that a historical peer selected the version.

## Old to current mapping

| 0.7.0 AutoResearch | Current public shape | Fixture |
| --- | --- | --- |
| research service candidate board | managed `Medium` operations | `publish`, `read` |
| peer review / warning | Medium review event | `review` |
| Host best-by-train selection | Program member reads and writes a reconstructed selection | `select` |
| research events and service calls | exported `Record` | `openRecord(...).history()` and `.verify()` |

This does not claim that a local counterexample is an official failure. It also does not turn cancellation or missing final evaluation into score zero. Missing historical fields remain `null`.

## Reproduce locally

```sh
npm run build
node dist/examples/swarm-program/autoresearch-migration/index.js
```

The command writes the exported Record to `/tmp/anyswarm-autoresearch-migration-record.json` and a separate whitelist decision table to `/tmp/anyswarm-autoresearch-migration-evidence.json`. The table contains the same-run `runId`, actual operation IDs, change IDs, cursor versions, result change ID, candidate scores, and the redacted counterexample summary. The Record payload remains unchanged and is intentionally treated as an integrity source, not a business payload store.

```sh
node examples/swarm-program/autoresearch-migration/offline-verify.mjs \
  /tmp/anyswarm-autoresearch-migration-evidence.json \
  /tmp/anyswarm-autoresearch-migration-record.json
```

This verifier is a new offline process. It imports no fixture or historical file, and runs no model or checker. It recomputes the highest stored train score (`56.900842 > 56.839828`) and reports C47, treats the counterexample as a warning, and keeps C52 final as unknown (`null`). The negative checks reject a missing run association and a mismatched run ID. Record `verify` proves consistency and the report fields only. Business recomputation proves the whitelist rule over this sample. Neither proves omitted raw payloads, model messages, or an official final for C52.

## Open engineering decisions

The fixture does not settle whether reviewed counterexamples become a hard selection gate, how no-change polling should stop, how queue/cancel reasons should be represented, or how much cross-member evidence is exported. Those choices require owner review before any public API or product default changes.
