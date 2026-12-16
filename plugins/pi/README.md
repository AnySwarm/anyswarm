# AnySwarm for Pi

Run two background Pi peers from your current conversation. Check their progress, steer one peer or compare separate worktrees. Peers use your Pi model configuration and consume additional tokens. Use a trusted project on Linux or macOS.

## Install

For a published gallery version use `pi install npm:@anyswarm/pi-freeswarm`. The npm package includes a dependency on the AnySwarm CLI. Restart Pi and run `/swarm-status` to check discovery without starting a model.

From a source checkout, put the AnySwarm CLI on PATH and run `pi install ./plugins/pi`. Keep the directory in place. Use one installation at a time.

## Try it

- `/swarm Investigate the flaky parser test. Preserve my changes.` starts two peers sharing your files.
- `/skill:swarm Review this diff with two peers for ten minutes. Do not edit files.` lets Pi plan the work. A prompt cannot enforce read-only access.
- `/swarm-status` refreshes the footer snapshot and shows per-peer states and reported tokens for the newest active Pi run. If none are active it shows the latest closed run. Use `/swarm-status <run>` to select another run. Unreachable runs show recorded data.
- Ask Pi to send a correction, inspect replies and close the run. Verify the changes before accepting them. Closing preserves edits.

Remove with `pi remove npm:@anyswarm/pi-freeswarm` or use the original source path for a checkout install.
