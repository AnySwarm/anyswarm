# Built-in Agent Service

Use `agentControlProfiles(model, image)` in the Host's `createRuntime` options along with an empty `new ServiceRegistry()`. Supply an installed Pi Worker image and the model alias from the Host configuration. Set `maxAgents` to at least 2. The Runtime registers `agent`; the lead's Profile grants its four calls. The child has no Service permissions.

Spawn the lead with the contents of `flow.sh` in its initial files and ask the lead to run `bash flow.sh`. The script uses the Worker-provided `swarm` and `jq`. It reads the actual child ID from the spawn reply, gets the child, accepts a follow-up input and stops it. The send receipt shows delivery state. To wait for the child's work, observe its settled event before stopping it.

```ts
import { readFile } from 'node:fs/promises';
import { createRuntime, runInput, ServiceRegistry, type CreateRuntimeOptions } from '@luna-shi/anyswarm';
import { agentControlProfiles } from './profiles.js';

export async function runControlDemo(
  config: Omit<CreateRuntimeOptions, 'profiles' | 'services' | 'maxAgents'>,
  image: string,
) {
  const runtime = await createRuntime({
    ...config, profiles: agentControlProfiles('default', image),
    services: new ServiceRegistry(), maxAgents: 2,
  });
  try {
    const lead = await runtime.spawn({
      profile: 'lead', requestId: 'lead',
      files: { 'flow.sh': { encoding: 'utf8', data: await readFile(new URL('./flow.sh', import.meta.url), 'utf8') } },
    });
    return await runInput(runtime, lead.id, 'Run bash flow.sh and report the send and stop receipts.', { requestId: 'control-demo' });
  } finally {
    await runtime.close();
  }
}
```

Copy this directory and install the candidate package outside its checkout. Import the public SDK from `@luna-shi/anyswarm` and call the function with the same Sandbox and model configuration used by your Harness. Inspect the four Service calls with `anyswarm trace --root ./runs` when that is the configured output directory.
