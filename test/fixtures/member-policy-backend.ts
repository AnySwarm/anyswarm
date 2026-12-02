export { createSandbox, claimOpenSandboxBackend } from './core-agent-service-backend.js';
import { openOpenSandboxBackend as open, transport } from './core-agent-service-backend.js';

export async function openOpenSandboxBackend(...args) {
  const backend = await open(...args);
  return { ...backend,
    async interrupt(agentId, request) {
      transport.interruptCalls ??= [];
      transport.interruptCalls.push({ agentId, ...request });
      transport.spawns.get(agentId).onEvent({ type: 'settled', outcome: 'aborted' });
      return { status: 'interrupted' };
    },
  };
}
