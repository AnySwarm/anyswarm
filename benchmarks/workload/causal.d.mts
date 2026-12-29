export function digest(value: unknown): string;
export function path(row: unknown): [number, number, number] | 'INVALID' | 'INCONCLUSIVE';
export function union(row: unknown): number | 'INVALID';
export function opportunity(row: unknown): [string, number | null];
export function burst(row: unknown): [number, number | null] | 'INVALID';
export function attribute(row: unknown): {
  state: 'known' | 'unknown' | 'invalid';
  layer: string | null;
  durationMs: number | null;
};
export type ReplayResult = {
  status: 'MATCHED' | 'BLOCKED' | 'INCONCLUSIVE' | 'DIVERGED' | 'INVALID';
  reason?: string;
  traffic?: 'controlled';
  origin?: 'synthetic' | 'historical';
  baselineEndMs?: number;
  candidateEndMs?: number;
  potentialSavingMs?: number;
  sourceWaitReductionMs?: number;
  modelRequests: 0;
  naturalSamples: 0;
  limitations?: string[];
};
export function replay(selection: unknown, source?: { events: unknown[] }): ReplayResult;
