import { appendFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { createOpenSandboxManager, type OpenSandboxManagerOptions, type SandboxProvider } from '@anyswarm/core';

type Host = Pick<OpenSandboxManagerOptions, 'endpoint' | 'apiKey' | 'useServerProxy'>;

export function twoMachineProvider({ controller, remote, controllerWorkers, remoteWorkers, publicUrl, image, placementFile }: {
  controller: Host;
  remote: Host;
  controllerWorkers: number;
  remoteWorkers: number;
  publicUrl: URL;
  image: string;
  placementFile?: string;
}): SandboxProvider {
  const { hostname, port, origin } = publicUrl;
  if (publicUrl.protocol !== 'http:' || !isIPv4(hostname) || hostname === '0.0.0.0' || hostname.startsWith('127.') ||
      !port || publicUrl.href !== origin + '/') {
    throw new Error('Use a Worker-reachable controller IPv4 address and explicit HTTP port for ANYSWARM_RUNTIME_PUBLIC_URL.');
  }
  if (![controllerWorkers, remoteWorkers].every(count => Number.isSafeInteger(count) && count > 0)) {
    throw new Error('Configure at least one Worker on each machine.');
  }
  const total = controllerWorkers + remoteWorkers;
  const networkPolicy = {
    defaultAction: 'deny',
    egress: [{ action: 'allow', target: hostname, ports: [Number(port)] }],
  };
  const openManager = (host: Host, workerImage: string) => createOpenSandboxManager({
    ...host, image: workerImage, egressMode: 'dns+nft', resourceLimits: { cpu: '2', memory: '4Gi' },
  });
  let allocated = 0;

  return {
    id: 'two-machine-opensandbox',
    version: '1',
    capabilities: { networkAllowlist: true },
    async preflight() {
      await Promise.all((['controller', 'remote'] as const).map(async label => {
        const manager = openManager(label === 'controller' ? controller : remote, image);
        try {
          await manager.preflight();
        } catch {
          throw new Error(`OpenSandbox ${label} preflight failed. Check the Lifecycle URL, API key and SSH forward for that host.`);
        } finally {
          await manager.close();
        }
      }));
    },
    openManager(workerImage) {
      if (allocated === total) throw new Error('All AutoResearch Worker placements have been allocated.');
      const previousRemote = Math.floor(allocated * remoteWorkers / total);
      allocated++;
      const currentRemote = Math.floor(allocated * remoteWorkers / total);
      const local = currentRemote === previousRemote;
      const manager = openManager(local ? controller : remote, workerImage);
      const ensureExecution = manager.ensureExecution.bind(manager);
      manager.ensureExecution = async options => {
        const execution = await ensureExecution({ ...options, networkPolicy });
        if (placementFile) {
          const metadata = options.metadata as { runtime_id?: string } | undefined;
          const placement = { host: local ? 'controller' : 'remote', agentId: options.agentId,
            sandboxId: execution.sandbox_id, runtimeId: metadata?.runtime_id, at: new Date().toISOString() };
          await appendFile(placementFile, JSON.stringify(placement) + '\n', { mode: 0o600 });
        }
        return execution;
      };
      return manager;
    },
    async prepareSandbox({ bridgeUrl, modelUrl, additionalEndpoints, workspace, assertOpen }) {
      assertOpen();
      if (workspace || additionalEndpoints.length || new URL(bridgeUrl).origin !== origin || new URL(modelUrl).origin !== origin) {
        throw new Error('The two-machine example requires one controller callback and private Worker workspaces.');
      }
    },
  };
}
