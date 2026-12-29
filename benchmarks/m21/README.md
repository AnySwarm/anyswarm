# M2.1 frozen behavioral baseline

[Issue #417](https://github.com/AnySwarm/anyswarm/issues/417) implements the
[design at 8cfa53c3](https://github.com/AnySwarm/anyswarm/blob/8cfa53c372736c932e8a9f2be5875cc6a5c4b4f0/docs/designs/swarm-program/M2.1.md).
`baseline.json` records the repaired #415 product at `6413f45d`, merged as
`ebe71c04`. Its package, independent reference index, installed candidate index,
verifier and strict report are fixed to [EXP-21](https://github.com/AnySwarm/anyswarm/issues/414#issuecomment-8152325020).
The earlier `6468b065` remains the known failing review control.

The minimum is 74 IDs, 160 inputs, 539 assertions and 172 negative controls.
Every input has a canonical JSON digest. Every assertion name and negative
signature is retained. File-based inputs are resolved before hashing. Only
fixture identity and public metadata are committed. Original native requests,
repositories, secrets and private local paths remain outside the repository.

| Program | Product entry | Independent comparison | Baseline |
| --- | --- | --- | --- |
| B | `expressiveness/board.ts` and `live/board.ts` | `reference/B.mjs`, passive protocol and actual native inputs | 5 IDs, 6 inputs, 24 assertions, 14 controls |
| L | `reference/legion/team.ts` | `reference/L.py`, pinned Legion Controller, Board and Git | 18 IDs, 37 inputs, 65 assertions, 36 controls |
| G | `reference/compiler/program.ts` | `reference/G.py`, real Git and independent compiler tests | 7 IDs, 10 inputs, 28 assertions, 12 controls |
| A | `reference/agensh/program.ts`, `autonomous.ts`, `system.ts` | `reference/A.py`, pinned Agensh services and actual native recipient | 16 IDs, 28 inputs, 89 assertions, 31 controls |
| S | `reference/scalemas/program.ts` | `reference/S.py`, independent numerical rules and SQLite witnesses | 8 IDs, 28 inputs, 178 assertions, 27 controls |
| R | `reference/research/program.ts` and `live.ts` | `reference/R.py`, independent document rules and actual delivered result | 7 IDs, 14 inputs, 31 assertions, 15 controls |
| T | `reference/teams/program.ts` and `live.ts` | `reference/T.py`, independent task rules and actual recipient input | 9 IDs, 25 inputs, 79 assertions, 27 controls |

Author entries in the table are relative to
`examples/swarm-program/expressiveness/`, and oracle entries to
`benchmarks/fidelity/`. The manifest gives full paths and historical source
hashes, tool selections, timing rules, evidence boundaries, captured Record
counts, terminal outcome counts and cleanup summaries for each row. Component
checks can have no Host Record. Every captured Record in the repaired baseline
reports stopped execution and released resources. Independent integration
witnesses check the corresponding actual resource cleanup. Task correctness
still depends on its own domain assertions.

`verifyBaseline` checks current fixture definitions against the frozen minimum.
It permits additional IDs, vectors, assertions and negative controls, while
rejecting removed or altered frozen inputs and controls. Intentional behavior
changes require an explicit comparison and reviewed update to the frozen
manifest. The test uses files in the checkout and does not need Git history,
model credentials, a sandbox service or the historical private evidence.

```sh
npm run test:focus -- test/m21-baseline.test.ts
```

P0 records the prior five review findings and four final review groups. It
also preserves the original eight merge probes, which went from 1/8 to 8/8.
The `legacy-l2` negative first differs from pinned Legion at exactly 60,000 ms
in L04/idle. These are historical evidence pins. The fixture-retention test
cannot substitute for running the migrated Programs. P5 must collect all
mandatory comparisons from one candidate archive and repeat strict offline
verification with both index pins. The repaired reference and each M2.1
candidate keep separate identities and results.

The design decisions for P0 were to retain a minimum list instead of asserting
that future coverage stays exactly equal, and to store sanitized semantic
coordinates and hashes instead of copying private observations. Historical
entry hashes remain tied to the repaired revision while application code is
migrated. They are provenance, not a restriction against source changes.

## Installed author check

From a clean build, provide the same archive and SHA-256 pair as the
[fidelity checks](../fidelity/README.md), then run `npm run test:m21`.
This compiles the strict type suite and checks the frozen floor. It stages
an isolated consumer for public author tests, native tool projection using
a controlled transport, passive Board and an independent Git generation
test. The shared CI candidate is reused. Docker and real native clients
belong to the separate B and G integration checks. Neither this command nor
the frozen inventory establishes all seven migrations.
