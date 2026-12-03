# Personal

Personal receives GitHub Issue and linked PR requests in the background. The user and GitHub inbox address a Router, which assigns scoped Pi Workers and a read-only Reviewer as needed. See [the full Personal requirements](https://github.com/AnySwarm/anyswarm/pull/320).

## Connect and start

Use Node.js 22.19 or later, Git and an existing Pi/OpenSandbox connection. Run `anyswarm setup --backend pi` for host setup. This candidate's end-to-end acceptance uses Linux. Set `ANYSWARM_MODEL_URL` to the full Responses endpoint and `ANYSWARM_MODEL_ID` to the model ID. Optional `ANYSWARM_MODEL_PROVIDER`, `ANYSWARM_MODEL_TOKEN` and `ANYSWARM_MODEL_HEADERS_JSON` follow the model provider. For a reasoning model outside the built-in model catalog, set `ANYSWARM_MODEL_REASONING=true`. Keep credentials in the host environment or credential manager.

Export the SDK example and install its pinned dependencies. Run the operator
from the same launch directory for each command.

```sh
anyswarm eject super --dir ./personal-src
cd ./personal-src
npm install
npm exec -- anyswarm run ./operator.ts setup --repo owner/project --path README.md
npm exec -- anyswarm run ./operator.ts start
npm exec -- anyswarm run ./operator.ts jobs
```

Setup can infer the repository from a GitHub `origin`. It defaults to the
authenticated GitHub login and `README.md`. Use repeated `--user` or `--path` to
allow other logins or up to eight existing UTF-8 files. Set
`ANYSWARM_SUPER_GITHUB_TOKEN` or use an existing GitHub CLI login. Allow Issues
and Pull requests read/write and Contents read. Draft PR publication also
needs Contents and Pull requests write. Setup verifies identity, reads, Pi and
local model configuration. The first real work item verifies Worker and model
connectivity. `jobs` and `logs` show the last background failure and its repair hint.

## Work with the Router

Post `/super Update the installation instructions` on an Issue in scope, or run
`npm exec -- anyswarm run ./operator.ts ask '#123' Update the installation instructions`.
GitHub follows the original Issue or its bound Draft PR. Use the same operator
with `jobs '#123'` to view status, artifacts and decisions, `answer '#123' <text>`
to respond, `approve '#123'` to publish, or `reject '#123' [reason]` to decline.
An unambiguous work ID prefix also works. Setup's `--publish` opts into automatic
publication.

Use `stop-work <work>` to stop one item, `logs` for the daemon log path, and
`npm exec -- anyswarm run ./operator.ts stop` to stop the daemon and wait for
its cleanup receipt. Use `anyswarm trace --root <state-directory>/runs` to
inspect Runtime records. The daemon keeps running between operator commands.

State is keyed by the launch directory and lives under `$XDG_STATE_HOME/anyswarm/personal` or `~/.local/state/anyswarm/personal`. To reuse state across launch directories, set `ANYSWARM_SUPER_STATE_DIR` to the same absolute, private path. Stop an older candidate before starting a new version against its state. A restart retains tasks, verified artifacts, decisions and pending replies. Unknown GitHub mutations are reconciled by identity. Personal reads a newly linked PR's comments even if it has already advanced the repository cursor during recovery. The original Sandbox can require cleanup after a crash. Same-host recovery uses the original Worker-reachable address and `ANYSWARM_SUPER_CALLBACK_PORT` when set.

## SDK clients

Import the exported `project.ts` into an application or use `observe` from
`daemon.ts` to connect to a running Personal daemon via `HarnessRpcClient`.
The SDK client can receive live questions and send answers by ID. The
operator commands and SDK use the same persisted Inbox and ownership lock.
