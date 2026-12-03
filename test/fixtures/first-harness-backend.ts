// Replace only the external Worker transport. Runtime, Bridge, Service schemas,
// file receipts, artifact collection and HarnessSession remain the real SDK.
import { createHash } from 'node:crypto';
import { decodeFileSeed, partialDigest } from '../../src/core/files/core-file-seed.js';
import { openOpenSandboxBackend as open } from './core-agent-service-backend.js';
export { claimOpenSandboxBackend, createSandbox, transport } from './core-agent-service-backend.js';

export const controls = {
  files: new Map<string, Buffer>(), destroyed: [] as string[],
  collectFailure: undefined as Error | undefined,
  exportBytes: undefined as Buffer | undefined,
  snapshotBytes: undefined as Buffer | undefined,
  reset() {
    this.files.clear(); this.destroyed.length = 0;
    this.collectFailure = this.exportBytes = this.snapshotBytes = undefined;
  },
};

export async function openOpenSandboxBackend(...args) {
  return {
    ...await open(...args),
    async snapshotFiles(agentId, { requestId }) {
      const bytes = controls.snapshotBytes ?? controls.files.get(agentId);
      const files = bytes ? { 'delivery.txt': { encoding: 'base64', data: bytes.toString('base64') } } : {};
      return { requestId, version: 1, scope: 'partial', files, digest: partialDigest(decodeFileSeed(files).digest) };
    },
    async *collect(agentId) {
      if (controls.collectFailure) throw controls.collectFailure;
      const bytes = controls.exportBytes ?? controls.files.get(agentId);
      if (bytes) {
        yield { type: 'file', path: 'delivery.txt', mode: 0o600, bytes: bytes.length };
        yield { type: 'chunk', data: bytes.toString('base64') };
        yield { type: 'fileEnd', sha256: createHash('sha256').update(bytes).digest('hex') };
      }
      yield { type: 'end', totalBytes: bytes?.length ?? 0, fileCount: bytes ? 1 : 0, directoryCount: 0 };
    },
    async destroy(agentId) { controls.destroyed.push(agentId); },
    resource(agentId) {
      return { sandboxId: `fixture-${agentId}`, providerId: 'first-harness-provider', resourceKey: `first-harness/${agentId}`,
        creation: 'created', executionStopped: true };
    },
  };
}
