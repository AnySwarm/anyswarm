# FreeSwarm for DeepSeek Harness

Give an existing DSH root session a group of native DSH peers in the same working directory. The root stays available for other work. DSH owns authorization, model selection, admission, child sessions and completion notifications.

## Discover

In DSH 0.3.0-rc.2, enable **Custom plugin indexes** under **Experimental plugins**. Open **Plugins → Discover → Add index source** and paste the [AnySwarm index URL](https://raw.githubusercontent.com/AnySwarm/anyswarm/4e728db8899c84bb7c3fb367d20df2ee2a0d356a/plugins/dsh/market.json). Search for AnySwarm and confirm the Git commit and package directory. Restart the profile. Use only one installation source.

## Install from source

This local bundle targets **DSH 0.2.2-rc.5 and 0.3.0-rc.2** with the base profile's in-process `spawn` provider and subagent controls. From the AnySwarm checkout, add it to the profile you use. For example, to use Web:

```sh
dsh plugin --profile web add ./plugins/dsh
dsh --profile web --dump-config
```

Check for `anyswarm-freeswarm` in the configuration, restart that profile and open the project you want the peers to share. The local install links this directory, so keep it in place. Remove the bundle with `dsh plugin --profile web remove @anyswarm/dsh-freeswarm` and restart. No change to your model account or AnySwarm CLI installation is required.

Optionally copy the [FreeSwarm skill](skills/freeswarm/SKILL.md) to `.dsh/skills/freeswarm/SKILL.md` in the target project. The tools work without the skill.

## Example

> Use swarm_start to launch two peers. Investigate flaky parser tests together. Preserve my local edits, and leave a failing reproduction before changing the parser.

- `swarm_start({goal, count: 2})` returns the DSH names once the peers start. They receive the same goal with fresh context and no assigned roles. Omitted `count` defaults to two. Call again to add 1–6 new peers with the latest goal, within DSH's shared capacity and depth limits.
- Ask for `swarm_status({})` to see the live peers you can stop from this root, their launch batch and elapsed time. An empty result after a reload means this instance holds no handles. Check the host tree for remaining sessions.
- Use native `list_agents({})` to see the tree, including unrelated sessions. Use `send_message({agent, message})` to steer a named peer or resume it. Delivery confirms inbox acceptance. Check actual files and test results before reporting completion.
- `swarm_stop({name})` releases one live activation started by this plugin in this root. A later resumption has its own lifetime. Reloading the plugin drops its local handles. DSH keeps session history. The separate `interrupt_agent` tool depends on host settings and is disabled in the base profile.
- DSH 0.3 supports a capacity check before the batch. Both versions enforce capacity on individual admissions. If a batch fails to start, the plugin requests disposal of previously admitted peers in that batch. A running peer may already have edited files. Review the working tree after stopping. There is no automatic rollback.

This integration is scoped to DSH's local session tree. It uses no separate daemon or CLI run ID. Worktree creation, token limits, deadlines and sandbox selection are unavailable through these tools. Use a trusted project and the appropriate DSH permissions. Each peer can consume additional model usage.

[DSH bundle installation](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/user/develop/basic/publish.md) · [Native subagent API](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/subagent/subagent/src/types.ts)
