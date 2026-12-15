# Optional ways to organize a run

Adapt these examples to the current task. Use the run and member IDs from real tool responses.

## Reproduce together, then split

Start two peers with `swarm_start` in the shared directory. Give both the same objective and ask for a minimal reproduction. Once the failing check exists, add a peer with `swarm_spawn` and `workspace: "worktree"` to test a competing explanation. Check that its copy includes the reproduction. If needed, pass the reproduction through the shared directory. Compare both fixes with the same tests before adopting changes.

## Compare independent candidates

Use `swarm_create` with a measurable objective, a time limit and `maxAgents: 2`. Call `swarm_spawn` twice, each with `count: 1`, `workspace: "worktree"` and a different optional `message` suggesting an approach. Use a common baseline and validation command. Stop a losing route when the evidence is sufficient. Recheck the preferred change against the user's current files before integration.
