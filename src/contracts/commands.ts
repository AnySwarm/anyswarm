import type { CommandFailure, Target } from './sdk.js';

type Code = CommandFailure['code'];
const publicCodes = new Set<Code>([
  'DENIED',
  'CONFLICT',
  'FULL',
  'CLOSING',
  'UNSUPPORTED',
  'GAP',
  'UNKNOWN',
  'INVALID',
  'EXPIRED',
  'UNAVAILABLE',
]);

// Adapters may throw arbitrary driver errors. Only public classifications cross the port.
export function commandCode(error: unknown, fallback: Code): Code {
  const code = (error as CommandFailure | null)?.code;
  return code && publicCodes.has(code) ? code : fallback;
}

export function failure(code: Code, operationId?: string) {
  return Object.assign(new Error(code), { code, operationId, retryable: code === 'FULL' || code === 'UNAVAILABLE' });
}

export function reject(code: Code, operationId?: string): never {
  throw failure(code, operationId);
}

export function same(a: Target, b: Target) {
  return !!a && !!b && a.kind === b.kind && a.run === b.run && a.generation === b.generation && a.id === b.id;
}

/** Internal proof, minted only after a local managed write rolled back. */
export class ManagedRollback extends Error {
  readonly retryable = true;
  constructor(readonly code: 'FULL' | 'UNAVAILABLE', readonly operationId: string) {
    super(code);
  }
}
