import { openOpenSandboxBackend as open, transport } from './core-agent-service-backend.js';
import { readFile as read } from 'node:fs/promises';
export { createSandbox, claimOpenSandboxBackend, transport } from './core-agent-service-backend.js';

export const reportReads = { beforeReturn: undefined, completed: 0 };
export async function readFile(...args) {
  const result = await read(...args);
  await reportReads.beforeReturn?.();
  reportReads.completed++;
  return result;
}

export async function openOpenSandboxBackend(...args) {
  return {
    ...await open(...args),
    async *collect(agentId, specification) {
      const records = await transport.onCollect?.(agentId, specification);
      if (records) yield* records;
      else yield { type: 'end', totalBytes: 0, fileCount: 0, directoryCount: 0 };
    },
  };
}
