---
name: freeswarm
description: Start native DSH sessions for a shared task when the user asks for a swarm.
---

1. Work from the root session. Confirm that the current directory is the intended shared project.
2. Use `list_agents` for remaining capacity. Call `swarm_start` once with the user's goal, constraints and acceptance checks in `goal`. Set `count` to the requested number of new peers, or let it default to two.
3. Keep the returned names. Use swarm_status to check live peers, batch and elapsed time. After reload, use list_agents to check the session tree even if swarm_status is empty. The peers work independently and DSH delivers completion notices. Continue other useful work. Use `send_message` to change requirements for each affected peer. Call `swarm_start` again to add peers with the latest goal.
4. Use `swarm_stop` with one returned name to release its live activation. Recheck the actual files and run the relevant tests before reporting success.

This integration uses the current shared directory. It cannot enforce separate worktrees, deadlines or token budgets. If those constraints matter, explain the limitation before starting.
