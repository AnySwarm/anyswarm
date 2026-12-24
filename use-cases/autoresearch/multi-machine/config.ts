import { defaultResearchConnection, modelFromEnvironment } from '../config.js';
import { frontierDemo } from '../demo.js';
import { twoMachineProvider } from './provider.js';

const env = process.env;
const publicUrl = new URL(env.ANYSWARM_RUNTIME_PUBLIC_URL ?? 'http://0.0.0.0');
const image = env.ANYSWARM_WORKER_IMAGE?.trim();
const remoteKey = env.ANYSWARM_REMOTE_LIFECYCLE_KEY;
const remoteEndpoint = env.ANYSWARM_REMOTE_LIFECYCLE_URL ?? 'http://127.0.0.1:18539/v1';
const controllerWorkers = Number(env.ANYSWARM_CONTROLLER_WORKERS ?? 1);
const remoteWorkers = Number(env.ANYSWARM_REMOTE_WORKERS ?? 1);
const workSeconds = Number(env.ANYSWARM_WORK_SECONDS ?? 120);

if (!image || !remoteKey?.trim()) {
  throw new Error('Set ANYSWARM_WORKER_IMAGE to the same explicit Worker image on both hosts and load ANYSWARM_REMOTE_LIFECYCLE_KEY.');
}

const local = defaultResearchConnection({ image, connection: { publicUrl: publicUrl.href } });
const { lifecycleBaseUrl: controllerEndpoint, apiKey: controllerKey, useServerProxy } = local.sandbox;
if (!controllerKey || new URL(controllerEndpoint).href.replace(/\/$/, '') === new URL(remoteEndpoint).href.replace(/\/$/, '')) {
  throw new Error('Configure an authenticated controller OpenSandbox and a distinct remote Lifecycle URL.');
}

const sandboxProvider = twoMachineProvider({
  controller: { endpoint: controllerEndpoint, apiKey: controllerKey, useServerProxy },
  remote: { endpoint: remoteEndpoint, apiKey: remoteKey, useServerProxy: true },
  controllerWorkers, remoteWorkers, publicUrl, image, placementFile: env.ANYSWARM_PLACEMENT_FILE,
});

export default frontierDemo({
  image, sandbox: { ...local.sandbox, egressMode: 'dns+nft' }, sandboxProvider, controllerWorkers,
  connection: { publicUrl: publicUrl.href, bindHost: publicUrl.hostname, bindPort: Number(publicUrl.port) },
  model: modelFromEnvironment(),
  budget: { workers: controllerWorkers + remoteWorkers, workMs: workSeconds * 1000, maxEvaluations: 100 },
  continueAfterTrainBudget: true,
});
