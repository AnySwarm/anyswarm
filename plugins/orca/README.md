# AnySwarm for Orca

Run `orca plugin inspect ./plugins/orca` from the AnySwarm checkout. Review the requested `agent:read` permission before installing with `orca plugin install ./plugins/orca --approve <fingerprint>`. Replace the placeholder with the approval fingerprint printed by the install command without --approve. Open AnySwarm in the sidebar. Press Refresh after switching workspaces or when you need a new snapshot. It includes all agents Orca lists in the focused workspace, including unrelated work.

Choose Free, Repair, Compare or Review for guidance. The panel never launches, messages or stops an agent. For example, ask the coordinator to use AnySwarm with the Orca backend to review the current change with two workers, one for behavior and one for cleanup. This requires the native AnySwarm CLI on PATH. Use Codex or Pi when you need separate candidate worktrees.

For local verification run `orca plugin validate ./plugins/orca`, `orca plugin test ./plugins/orca` and `orca plugin check ./plugins/orca` with the Orca plugin developer resources installed.
