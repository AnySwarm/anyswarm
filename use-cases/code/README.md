# Code use case

Code runs a coding Agent in a writable Sandbox, verifies a candidate on the Linux
host and applies authorized edits to the project. Ask the lead Agent to delegate
a separable task when you want an editor to work in parallel. Between turns,
Code reconciles edits made by the user and returns conflicting paths for review.

Use the candidate built from this checkout described in
[SDK preparation](../README.md#run-an-example-from-its-directory). Prepare
OpenSandbox, a supported Pi or Codex Worker and a model route. Export the source
outside the target project and install its matching SDK archive. Published
packages retain their own bundled guides and source layout.

```sh
anyswarm eject code --dir ./my-code
cd ./my-code
npm install
npm run start -- --cwd /path/to/project --config ./trusted.ts --prompt "Add a test for empty input" --output-dir ./runs
anyswarm trace --root ./runs
```

The default configuration reads `ANYSWARM_MODEL_URL`, optional
`ANYSWARM_MODEL_TOKEN`, `ANYSWARM_MODEL_ID` and `ANYSWARM_MODEL_PROVIDER`.
Code-specific `ANYSWARM_CODE_*` values take precedence. The example command uses
an explicit trusted config. Set `check` to an argv array to authorize
verification, or set `check: false` to skip it. Checks run with the host user's
permissions in a temporary copy and can reuse a supported Node dependency
installation. A failed check or writeback conflict retains the original files.
The Run report includes verification, changed paths and the retained diff.

For follow-up turns and questions, import the Harness in an application and
drive it through `createHarnessSession`, or connect to
`npm run start -- --mode rpc --lifetime interactive --interaction questions`
with `HarnessRpcClient`. Send the target directory in the RPC `run` input.
See [HarnessSession clients](../../examples/harness-session/README.md) for the protocol and
[Code architecture](../../docs/architecture/26-code.md) for writeback rules.
