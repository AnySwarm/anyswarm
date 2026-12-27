import type { GitEvent } from './server.js';

export type GitCase = 'G0' | 'G1' | 'FG' | 'A0' | 'A1' | 'FA';
export interface GitProof {
  initial: string;
  clones: { agent: string; head: string; at: number }[];
  events: GitEvent[];
  final: string;
  sealedAt: number;
  /** Digest of the entire frozen Git checkout, not just the solution directory. */
  digest: string;
  /** The late requests actually tried against the retired authorities. */
  late?: { actor: string; successor?: string; at: number; port?: string; http: number;
    packetDigest?: string; before?: string; after?: string;
    queued?: { at: number; activation: string; requestId: string; digest: string } };
}
