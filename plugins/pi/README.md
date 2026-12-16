# AnySwarm for Pi

Install a build of the AnySwarm CLI with native swarm support and check `anyswarm swarm --help` on your PATH. Use a configured Pi model in a trusted project. From the repository root, run `pi install ./plugins/pi` and restart Pi. For a temporary session use `pi -e ./plugins/pi/index.ts --skill ./plugins/pi/skills/swarm/SKILL.md`.

Try `/skill:swarm Review the current diff with two peers. Do not edit files. Stop after ten minutes.` The host chooses free, repair, compare or review and operates the tool. The shortcut `/swarm <goal>` always launches two shared peers. Check `anyswarm list` and close remaining runs with `anyswarm close <run>`. Closing preserves edits. Remove with `pi remove ./plugins/pi` from the same directory.

This package contains a Pi extension and skill. It does not install the CLI, supply credentials or replace Pi's model configuration.
