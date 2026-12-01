# Built-in Agent Service

Use `agentControlProfiles(model, image)` in the Host's `createRuntime` options along with an empty `new ServiceRegistry()`. Supply an installed Pi Worker image and the model alias from the Host configuration. Set `maxAgents` to at least 2. The Runtime registers `agent`; the lead's Profile grants its four calls. The child has no Service permissions.

Spawn the lead with the contents of `flow.sh` in its initial files and ask the lead to run `bash flow.sh`. The script uses the Worker-provided `swarm` and `jq`. It reads the actual child ID from the spawn reply, gets the child, accepts a follow-up input and stops it. The send receipt shows delivery state. To wait for the child's work, observe its settled event before stopping it.

Import `runControlDemo` from [run.ts](run.ts) and call it with your Sandbox, model and output configuration, plus the Worker image. Configure the model alias as `default`. The example starts the lead, runs the script and closes the Runtime in a finally block.

Copy this directory and install the candidate package outside its checkout. Inspect the four Service calls with `anyswarm trace --root ./runs` when that is the configured output directory.
