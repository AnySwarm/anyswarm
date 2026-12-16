# Editing this Parallel Swarm Harness

These instructions are for a Coding Agent customizing the exported application.
Read `README.md`, then the actual collaboration in `harness.ts`, configuration
in `config.ts`, and the Board and report checks before changing behavior.

- Import SDK capabilities from `@anyswarm/core`. Use the installed public types;
  do not depend on the AnySwarm repository's internal source or sibling examples.
- Keep the collaboration policy visible in ordinary TypeScript. One Harness
  creates one Runtime with researcher and synthesizer Profiles; the CLI/SDK/RPC
  clients use that same default Harness export.
- Read the user's repository from `context.initial.files` and their question
  from `context.input.prompt`. Preserve snapshot identity and independent Agent
  directories. Export results instead of modifying the user's original files.
- Honor `context.configuration`. Keep credentials in environment variables or
  the user's private config, and preserve the selected executor and connection.
- Let the host assign author IDs and rounds. Keep Service permissions, exact
  source checks and cross-author review checks when adapting the Board.
- Use `context.runWithRuntime` and `runInput` for owned work. Preserve cancellation,
  finite waits, raw export/cleanup receipts and pending resources. A failed
  business check is not a cleanup exception.
- State exactly what acceptance checks establish. Model text, file existence
  and valid citations do not establish semantic correctness. Add a task-specific
  checker only when the user has specified its actual acceptance rule.
- Verify changed behavior with focused deterministic checks and review the
  resulting report. Use live model calls only within the user's authorized
  endpoint, model and budget; identify any unrun integration checks honestly.

Run the edited source with `npm start -- --cwd /absolute/path/to/project
--prompt 'your question' --output-dir /absolute/path/to/runs`. The ejected
`package.json` pins the SDK archive recorded in `anyswarm-source.json`; changing
the application does not require a new AnySwarm framework or private API.
