# Customize this Subagents Harness

This file is for a Coding Agent editing an exported application. Start by reading
`README.md`, `project.ts`, `business.ts`, and `config.ts`. Read the installed
`@anyswarm/core` package-root TypeScript declarations for exact SDK signatures.

- Keep the application in ordinary TypeScript. `project.ts` exports the public
  `Harness`; one Runtime owns Root and its children. Do not create a Runtime for
  every Agent or add a second session/workflow abstraction.
- `config.ts` owns model, executor, Sandbox, capacity and deadlines. Respect the
  user's saved setup and explicit configuration. Keep tokens in the host
  environment; never put credentials in prompts, seed files or reports.
- `business.ts` assembles Profiles and Services. The controller in
  `harness/controller.ts` owns named children, messages, follow-up and closure.
  The Service adapter gets the caller from the authenticated Bridge; never trust
  an author or parent supplied in Agent text.
- Initial project files are captured once and passed to separate private
  Sandboxes. A child message does not synchronize files. Root must integrate
  contributions and write the requested deliverable in its own directory.
- Preserve accepted/unknown input receipts, cancellation, bounded close and raw
  export/cleanup receipts. An unknown write is reconciled with its original
  request ID. Do not silently retry it with a new identity.
- Define the application's actual output and business checks before editing.
  Agent settlement and file presence do not establish correctness. Generic
  Subagents returns `acceptance: not-run`; add a domain check only when its
  contract is explicit. Keep business failure separate from cleanup failure.
- Read `anyswarm-source.json` for the SDK identity. Install with `npm install`
  and run with the local `npm start` so source and SDK stay matched. Change the
  visible source here, rather than wrapping an inaccessible bundled Harness.

Use a real input directory and question for manual acceptance. Verify the
requested members contributed, inspect citations against the captured input,
read the exported result, and check cleanup. Deterministic test fixtures verify
protocol and failure handling; they are not evidence of model quality. Report
which checks ran and any remaining real-model acceptance separately.
