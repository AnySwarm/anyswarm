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

The command writes the exported Record to `/tmp/anyswarm-autoresearch-migration-record.json`. A separate process can inspect it without starting a Host or loading an adapter.

```sh
node --input-type=module -e "import { readFileSync } from 'node:fs'; import { openRecord } from './dist/src/analysis/index.js'; const r = openRecord(readFileSync('/tmp/anyswarm-autoresearch-migration-record.json')); console.log(JSON.stringify({verify:r.verify(), facts:[...r.history()].length, report:r.report()}, null, 2))"
```

The offline Record can prove internal consistency, the retained facts, and the report fields. It cannot prove the original model messages, hidden raw trajectories, or a final score that is stored as `null`.

## Open engineering decisions

The fixture does not settle whether reviewed counterexamples become a hard selection gate, how no-change polling should stop, how queue/cancel reasons should be represented, or how much cross-member evidence is exported. Those choices require owner review before any public API or product default changes.
