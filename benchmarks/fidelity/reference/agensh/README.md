# Fixed Agensh reference execution

The driver loads `microsoft/Agensh@b1b4a11e67d5dae759240b56c2babbbbf1344f73` from `AGENSH_REF`. It checks the complete commit and a clean checkout on every invocation. Python dependencies live outside the source checkout. Mini-router is copied and built with its original lockfile in each private work directory. Raw output records the functions actually called. Real Board checks use the unmodified MySQL seed and original route functions or HTTP server.

The following clarifications come from executing the pinned source and preserve the observed behavior.

- A08 enters the service through `verify_note` before `SharedLessons.prepare`. The verifier uppercases the type, strips and truncates content to 100 or 300 characters, then validates evidence. Thus 101/301-character service requests can be accepted and stored with shorter content. Calling `SharedLessons.prepare` directly on overlength input would reject it, which describes a different component boundary.
- A10 folds duplicate notes that a snapshot considered, and advances the reader cursor past every considered ID, including notes filtered out by expiry or replacement. A subsequently admitted identical FACT has a new persisted ID and can be delivered once as new content. The `readers` vector records this later publication. The separate `considered-stale` vector verifies that already considered folded, expired and replaced notes do not reappear without a new admitted entry. Each reader has its own cursor.
- A14 uses the admission timestamp saved in the identity. At the strict 45-minute boundary a fresh admission fails. An admission one millisecond earlier remains usable by a later connection. The `clock` vector executes the original atomic control writer and both original predicates. Full rotation is a separate service vector.

A native Codex client using a controlled local Responses endpoint is an explicitly labeled engineering variant. The original notice shim remains the MCP server wrapper. Copilot full-stack live fidelity requires its own recorded configuration.

## Services and native transport

Service vectors launch separate labeled disposable MySQL 8.4, Gitea 1.22.6 and Mattermost Team Edition 10.6 instances. Bootstrap, SQL seed, identity rotation and retired-account plugin come from the pinned upstream source. MySQL readiness uses TCP: the initializer's temporary socket-only server is not a usable readiness signal. Mattermost plugin mounts permit execution. The original secret-service Dockerfile builds the plugin dependency as `anyswarm-fidelity-agensh-secret:b1b4a11`; no prebuilt policy replacement is loaded. The source lock records the actual dependency artifacts.

A03 runs a native Codex CLI against the original MCP notice shim and a controlled read tool. A11 and A16 use the actual upstream Mattermost websocket listener, EventStore, BoardClient, Dispatcher, ACPSocketChannel, privilege-dropping ACP bridge and Codex app-server adapter. The neutral worker image is built from `worker.Dockerfile` (digest-pinned Python 3.13 plus Git); it contains no candidate SDK. Each native worker runs in a disposable container with private HOME, state, workspace and archive mounts. The bridge's scratch cleanup cannot affect host scratch directories. A short temporary symlink avoids the Unix socket path length limit and is removed afterward. Model traffic is directed only to an isolated loopback Responses endpoint; ambient credentials and user configuration are not supplied.

A11/A16's conversion fixture is an explicitly local engineering probe on the fixed task version, not a Pandoc benchmark score. Both receive the same source bytes and probe text in the public input. A predecessor supplies a lowercase helper. The native successor must see its public Git object in the actual model input, fetch it, use the helper, and publish the continuation. Main remains protected exactly as original bootstrap configured it: workers push a feature branch and merge a PR using their authorized account. The independent verifier reads main through Gitea and executes the source in a separate process. Removing the predecessor's lowercase operation reverses the local functional gain. A11 additionally attempts a genuinely conflicting stale Git edit. No local accept primitive is introduced.

The engineering run does not establish an original Copilot four-worker one-hour Pandoc result. That full-stack live comparison remains a separately configured and reported experiment. The controlled predecessor checkpoint is fixture setup; the successor's public read, fetch, edit, commit, push and PR merge are actual native actions. A13 separately exercises the original predecessor archive and private-state cleanup.

## Preparing dependencies

Install the pinned Board requirements into an isolated Python environment and select that interpreter as `AGENSH_PYTHON`. Populate the npm cache using an independent copy of upstream `core/mini-router` and its original `package-lock.json`; each vector then performs its own offline `npm ci` and build. The required service images must already be present; service startup uses `--pull=never`.

Build the two local dependency images before running service/native cases:

```sh
docker build -t anyswarm-fidelity-agensh-secret:b1b4a11 \
  -f "$AGENSH_REF/core/secret-service/Dockerfile" "$AGENSH_REF/core"
docker build -t anyswarm-fidelity-agensh-native:python313 \
  -f benchmarks/fidelity/reference/agensh/worker.Dockerfile \
  benchmarks/fidelity/reference/agensh
```

The native ELF can be selected explicitly with `FIDELITY_CODEX`; otherwise the driver discovers the installed `@openai/codex` native executable and records its SHA-256. No ambient Codex profile, authentication or provider endpoint is copied into the probe. Source, runtime, native binary and dependency image identities remain separate evidence.

## Reference preflight and invocation

The public runner needs these variables:

| Variable | Meaning |
| --- | --- |
| `AGENSH_REF` | Absolute path to a clean checkout at `b1b4a11e67d5dae759240b56c2babbbbf1344f73`. |
| `AGENSH_PYTHON` | Absolute isolated interpreter path with the upstream Board requirements installed; the outer runner selects this interpreter. |
| `FIDELITY_CODEX` | Optional absolute native Codex executable path. When unset, discovery uses `npm root -g` and the installed `@openai/codex` native binary. |
| `PATH` | Must resolve Docker, Git, Node.js and npm. Docker access must permit private containers and networks. |

Do not supply model credentials. The native clients receive private HOME/CODEX_HOME and only a dummy key for their local controlled endpoint. `MYSQL_DSN`, `AGENSH_ROUTER_DIST`, `BOARD_SERVICE_URL`, worker credentials and ACP paths are allocated by the driver for each invocation; they are internal and must not point at shared user services. No ambient backend profile is consulted.

Before running, verify the clean source revision, isolated interpreter imports (`fastapi`, `aiomysql`, `uvicorn`, `pydantic`), offline npm dependency cache, Docker daemon access and the five image tags used by the fixtures: `mysql:8.4`, `docker.gitea.com/gitea:1.22.6`, `mattermost/mattermost-team-edition:10.6`, `anyswarm-fidelity-agensh-secret:b1b4a11`, `anyswarm-fidelity-agensh-native:python313`. Record actual image IDs and native executable digest with the run. The dependency image builds above require network only during preparation; experiment model traffic stays local.

Invoke `"$AGENSH_PYTHON" -B benchmarks/fidelity/reference/A.py`, supplying one JSON packet on stdin with `id`, `vector`, `input` and a fresh absolute `work` directory. Use the corresponding vector input from `cases/A.json`. Stdout contains one JSON result; stderr contains diagnostics. A result with `blocked` is unavailable evidence, never a pass. Retain raw output only in ignored experiment storage. Normal service/native outputs include independently checked resource release, and the driver removes only its own scoped containers, network and temporary socket alias.

## Recipient history, deployment and timing boundaries

The source A05 establishes the original pagination and file bytes. Candidate A05
adds an independent deployment witness: 32 inline messages need no file; 33 show
only messages 2–33 inline, and the native client must read the advertised path
inside its own container to recover message 1's random marker and all 33 IDs.
The same container setup without staging the file must fail recovery. A host-side
read alone is insufficient evidence.

Candidate A16 now exercises the actual autonomous four-seat deployment with
original exported role/kickoff templates. The accelerated controlled test covers
one early retirement, a fresh context continuing a public Git contribution, and
one retirement after the admission cutoff without replacement. This complements
the upstream listener/ACP reference path described above; it does not replace it
or claim a Pandoc score. The original A16 witness and source identity are retained.

Both live adapters record capture start, SHA response receipt, and archive
readiness separately from the scheduled cutoff. Reference `atMs` retains its
original SHA-response meaning; candidate `capturedAt` retains archive-readiness
meaning. Compare `shaRespondedAt` across adapters for the same boundary. Earlier
26 ms/2053 ms observations remain historical measurements of different boundaries
and must not be relabeled as a latency comparison. Focused checks delay archive
export only and verify that the SHA receipt remains fixed.

`FIDELITY_AGENSH_PROMPTS` may select a prepared prompt-export directory for the
installed A16 candidate. The adapter still exports from the clean pinned source
and requires byte equality for `prompts/agents.md`, `prompts/kickoff.txt` and
`briefs.md`; it does not accept alternate role text. Without the variable it uses
a fresh export. `AGENSH_REF` and `AGENSH_PYTHON` are forwarded only to this trusted
handover fixture, never into worker environments.
