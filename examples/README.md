# Writing Programs

Start with [cli.ts](swarm-program/cli.ts), a three-reader reduction with two permits, no Controller and an atomic completion decision. See the [quickstart](../docs/en/quickstart.md).

- [index.ts](swarm-program/index.ts) connects a writer to a reviewer with a single permit.
- [claims.ts](swarm-program/claims.ts) replaces the owner of one task, rejects obsolete submissions and preserves ownership of a second task. Test with one or two execution permits.
- [patterns.ts](swarm-program/patterns.ts) includes independent listeners, an optional supervisor, direct delegation and a first-owner transaction.
- [codex.ts](swarm-program/codex.ts) keeps two private review threads across two revisions, then verifies both consumption prefixes before reading results. Calling this function uses your configured Codex provider and may incur charges.

The two historical download manifests supply documentation to the website only. They are excluded from the package.
