export { createSandbox, claimOpenSandboxBackend } from './core-agent-service-backend.js';
import { openOpenSandboxBackend as open, transport } from './core-agent-service-backend.js';

export async function openOpenSandboxBackend(...args) {
  const backend = await open(...args);
  return { ...backend,
    async snapshotFiles(agentId, options) {
      if (!transport.onSnapshot) throw new Error('The member policy fixture has no snapshot.');
      return transport.onSnapshot(agentId, options);
    },
    async interrupt(agentId, request) {
      transport.interruptCalls ??= [];
      transport.interruptCalls.push({ agentId, ...request });
      transport.spawns.get(agentId).onEvent({ type: 'settled', outcome: 'aborted' });
      return { status: 'interrupted' };
    },
  };
}
