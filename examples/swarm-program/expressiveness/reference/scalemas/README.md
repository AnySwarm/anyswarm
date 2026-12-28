# ScaleMAS reference

`scaleMASTrial` returns a Program using the public `definePolicy` and `defineMedium`
author API. Setup prepares each symmetric peer with identical knowledge/resource
access and its initial prompt. The Host starts execution after setup returns and
finishes the fixed initial batch after all initial turns settle successfully.

The serialized policy callback advances `store.step()` once per successful initial
turn when `autoSteps` is enabled (the default). Failed or cancelled turns do not
advance it. With `autoSteps: false`, only the caller's explicit `store.step()` at a
declared group boundary advances weights and the group budget. Wall time alone
never changes weights.

Both descriptors retain the existing transactional adapters and native tools.
Search, visit and resource inspection still charge the same per-member budget as
publication. Anonymous response projection, validation, weights, ranking and
append-only persistence remain owned by `ScaleMASStore`. `trial.managed` remains
available for deployment instrumentation and fault injection through the same
manifest. The Host owns binding, activation identity, fixed-batch termination and
resource cleanup; the application does not consume diagnostic observations to
track completion.

`scaleMASHistoryEnvironment` remains an explicit deployment history policy. It
reads the trusted `SessionIO.start` value, wraps native decisions in fresh homes,
and rewrites ten completed actions into a summary plus the latest three turns.
This controlled policy is distinct from native client compaction.
