# Editable TypeScript Harness

Run this source example with the CLI from the same candidate archive. Prepare
it using [SDK preparation](../README.md#run-an-example-from-its-directory).
Published versions retain their own bundled documentation.

```sh
anyswarm run ./harness.ts
anyswarm run ./harness.ts --config ./config.ts --prompt 'Create a greeting'
```

Edit `business.ts` and run the command again to change the result. `harness.ts`
defines the Harness lifecycle, `business.ts` contains its rule, and `config.ts`
provides its default public configuration. This example uses no model or Sandbox.

`anyswarm eject example --dir ./my-harness` exports these sources and a local SDK
archive. The generated package depends on that archive, so `npm install` retains
the exact candidate SDK. Direct `anyswarm run` can also resolve the invoking CLI's SDK.
Use the same candidate CLI recorded in `anyswarm-source.json`.

Application authors use the same export mechanism by providing `eject.json` in
`use-cases/code` or `use-cases/autoresearch`. Its `apiVersion`
is `1`, `entry` names the runnable TS entry, and `files` explicitly lists every
relative source, prompt, Service, public config and README needed by that app.
Credentials, `.env`, runtime records, dependencies and build directories are
excluded by the engine. Exporting into a nonempty directory fails.
