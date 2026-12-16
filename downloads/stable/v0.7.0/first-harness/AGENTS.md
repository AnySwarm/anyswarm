# Editing this Harness

This is consumer-owned source exported from AnySwarm. Use the public
`@anyswarm/core` entry and the SDK recorded in `anyswarm-source.json`; run `npm
install` here and use `npm run start` or `npm exec -- anyswarm`. Keep imports local
to this project or to declared dependencies.

- `config.ts` owns the connection, selected executor/model, shared model-request
  limit and foreground channel. Explicit `--config ./custom.ts` replaces this
  configuration; start from its exported defaults when changing one setting.
- `harness.ts` owns the two Profiles, turn order and completion checks.
  `context.runWithRuntime` owns close/report classification; `runInput` waits for
  each exclusive Agent turn. Keep business verification outside `afterClose`.
- `handoff.ts` owns the Service contract and authenticated caller evidence.
  The publisher may publish; the writer may take. Preserve request IDs and the
  fresh publisher-only reference when changing the exercise.
- Default foreground execution must finish without a question. `session.ts`
  deliberately enables questions for the SDK/RPC extension.
- Check both sandbox and exported `delivery.txt` bytes, including final newlines.
  Keep business acceptance, artifact export and cleanup separate. Preserve the
  original pending resources and receipts instead of inventing success after a
  timeout or missing export.

Make the smallest change needed for the user's task, keep credentials in trusted
configuration, and update this project's README when its commands or checks change.
