export { createSandbox, claimOpenSandboxBackend } from './core-agent-service-backend.js';
import { openOpenSandboxBackend as open, transport } from './core-agent-service-backend.js';

export const backendHooks: { open?: () => void; close?: () => void; destroy?: (agentId: string) => void } = {};

export async function openOpenSandboxBackend(...args) {
  backendHooks.open?.();
  const backend = await open(...args);
  return { ...backend,
    async close() { backendHooks.close?.(); await backend.close(); },
    async destroy(agentId) { backendHooks.destroy?.(agentId); await backend.destroy(); },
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
