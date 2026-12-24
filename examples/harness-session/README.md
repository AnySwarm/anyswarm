# HarnessSession clients

This deterministic example defines one custom `Harness` and consumes it
through the package-root SDK, typed JSONL RPC client and a text terminal. It
captures a supplied project, asks two independent business questions, records
subsequent text input, and saves answers before returning its cleanup result.
It demonstrates the protocol with local work and zero Runtimes. See [first-harness](../../docs/en/first-harness.md) for a publisher and writer exchanging data through a real Service and exporting a verified result.

Build a candidate archive from this checkout using
[SDK preparation](../README.md#run-an-example-from-its-directory), then install
it in an empty directory outside the checkout. Copy this candidate's sources.
Published packages retain their own versioned documentation and source layout.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?Set this to the absolute path of the archive built from this checkout}"
sdk=node_modules/@anyswarm/core
cp -R "$sdk"/examples/harness-session demo
cd demo
../node_modules/.bin/anyswarm run ./sdk.ts /absolute/path/to/project 'Run the direct SDK example'
../node_modules/.bin/anyswarm run ./rpc.ts /absolute/path/to/project 'Run the RPC example'
../node_modules/.bin/anyswarm run ./terminal.ts /absolute/path/to/project 'Ask me the two business questions'
```

The SDK and RPC programs answer both questions and send a subsequent input
before stopping. Each prints the final result, including artifact export and
cleanup. The terminal prints current state, output and questions. Enter text
to submit input, `/status` to refresh state, `/answer name "Ada"` and
`/answer confirm true` to answer the example questions, and `/stop` to finish.
