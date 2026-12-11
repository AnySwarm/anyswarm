# FreeHand Worker for AutoResearch

Build this Worker with Microsoft FreeHand v0.1.5 at commit `50ffa8842478ff61982d1b2b543fe8486412566c`. The image uses upstream's ACP server and its native tools and context. It also retains Pi from the base image for a matched comparison with the same local environment. [FreeHand source](https://github.com/microsoft/FreeHand/tree/50ffa8842478ff61982d1b2b543fe8486412566c)

Build from a prepared Pi Worker image of the same AnySwarm release that will run the Harness. Supply a verified local image tag or repository digest in `PI_WORKER`. Use a temporary build context and a local image tag.

```sh
git clone --no-checkout https://github.com/microsoft/FreeHand.git /tmp/anyswarm-freehand-source
git -C /tmp/anyswarm-freehand-source checkout --detach 50ffa8842478ff61982d1b2b543fe8486412566c
build_context=$(mktemp -d)
cp ./freehand/{Dockerfile,adapter.mjs,executor.json} "$build_context"
(
  cd /tmp/anyswarm-freehand-source
  uv build --wheel --out-dir "$build_context"
  uv export --frozen --no-dev --no-emit-project --format requirements-txt --output-file "$build_context/requirements.txt"
)
docker build --build-arg "PI_WORKER=$PI_WORKER" --tag anyswarm-research:freehand "$build_context"
docker image inspect --format '{{.Id}}' anyswarm-research:freehand
```

Make the image available to your OpenSandbox provider. In the trusted configuration, select it with the Core adapter factory.

```ts
import { createExecutorAdapter } from '@anyswarm/core';
import { frontierDemo } from './demo.js';

const image = 'anyswarm-research:freehand';
const executor = createExecutorAdapter({
  kind: 'freehand',
  name: 'FreeHand',
  protocol: 'anyswarm-executor-v1',
  version: '0.1.5',
  compatibleVersions: ['0.1.5'],
  modelProtocols: ['responses'],
  image,
  capabilities: {
    activeSteer: false,
    followUp: false,
    conditionalInput: false,
    queuedInputCancellation: false,
    contextFork: false,
    steeringModes: ['all'],
  },
});

export default frontierDemo({ image, executor, reviewDelivery: 'turn-boundary' });
```

Supply the same Responses model configuration to prepare and run. The adapter requests medium reasoning effort and uses one ACP session per peer. Its private FreeHand configuration sets `session_titles: 'off'` to suppress the separate low-effort model call that would otherwise generate a display title outside the session. FreeHand keeps its native tool and context behavior. The Worker gets a scoped model gateway token. Upstream credentials stay in the Host's model configuration. For a Pi run on the same image, select Pi and set `piThinkingLevel: 'medium'` and `reviewDelivery: 'turn-boundary'` in its configuration as well.
