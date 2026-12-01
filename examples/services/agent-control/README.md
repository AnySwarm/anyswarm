# Built-in Agent Service

Use `agentControlProfiles(model, image)` in the Host's `createRuntime` options along with an empty `new ServiceRegistry()`. Supply an installed Pi Worker image and the model alias from the Host configuration. Set `maxAgents` to at least 2. The Runtime registers `agent`; the lead's Profile grants its four calls. The child has no Service permissions.

Spawn the lead with the contents of `flow.sh` in its initial files and ask the lead to run `bash flow.sh`. The script uses the Worker-provided `swarm` and `jq`. It reads the actual child ID from the spawn reply, gets the child, accepts a follow-up input and stops it. The send receipt shows delivery state. To wait for the child's work, observe its settled event before stopping it.

Import `runControlDemo` from [run.ts](run.ts) and call it with your Sandbox, model and output configuration, plus the Worker image. Configure the model alias as `default`. The example starts the lead, runs the script and closes the Runtime in a finally block.

To run the copied source, set `ANYSWARM_SDK_ARCHIVE` to the absolute path of the matching candidate archive. In the copied directory, compile the TypeScript and copy the shell script beside the emitted JavaScript.

```bash
npm init -y
npm pkg set type=module
npm install --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
npm install --save-dev typescript @types/node
./node_modules/.bin/tsc --module nodenext --target es2022 --types node --outDir dist run.ts profiles.ts
cp flow.sh dist/flow.sh
```

With OpenSandbox configured for Pi, set `ANYSWARM_MODEL_URL` and `ANYSWARM_MODEL_ID` for your model endpoint. Set `ANYSWARM_MODEL_TOKEN` if the endpoint requires a bearer token. Launch the demo from the copied directory.

```bash
node --input-type=module <<'JS'
import { createSandbox, resolveSandboxConnection, workerImageFor } from '@anyswarm/anyswarm';
import { runControlDemo } from './dist/run.js';

const { ANYSWARM_MODEL_URL: url, ANYSWARM_MODEL_ID: model, ANYSWARM_MODEL_TOKEN: token } = process.env;
if (!url || !model) throw new Error('Set ANYSWARM_MODEL_URL and ANYSWARM_MODEL_ID');
const { lifecycleBaseUrl, apiKey, advertiseHost, publicUrl, image } = resolveSandboxConnection();
const result = await runControlDemo({
  executor: 'pi',
  sandbox: createSandbox({ lifecycleBaseUrl, apiKey }),
  connection: { advertiseHost, publicUrl },
  models: { default: { provider: 'openai', model, upstream: {
    url, headers: token ? { authorization: `Bearer ${token}` } : {},
  } } },
  outputDir: './runs',
}, image ?? workerImageFor('pi'));
console.log(JSON.stringify(result));
JS
```

Inspect the four Service calls with `./node_modules/.bin/anyswarm trace --root ./runs`.
