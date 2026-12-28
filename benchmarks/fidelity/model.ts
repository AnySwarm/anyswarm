import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const tree = resolve(import.meta.dirname, '../..');
export const root = existsSync(resolve(tree, 'package.json')) ? tree : resolve(tree, '..');
export const suite = resolve(root, 'benchmarks/fidelity');
export const counts = { X: 4, B: 5, L: 18, A: 16, G: 7, S: 8, R: 7, T: 9 };
export const roster = Object.entries(counts).flatMap(([group, n]) =>
  Array.from({ length: n }, (_, i) => group + String(i + 1).padStart(2, '0')),
);
export type Side = 'ref' | 'candidate';
export type Basis = 'local' | 'upstream' | 'public';
export type Verdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'BLOCKED' | 'NOT_RUN';
export type Vector = {
  name: string;
  input: Record<string, unknown>;
  file?: string;
  checks: string[];
  local?: string[];
  numeric?: string[];
  component?: string;
  requires?: string[];
  assumptions?: unknown;
};
export type Fault = {
  name: string;
  vector: string;
  key: string;
  value: unknown;
  raw?: boolean;
  path?: (string | number)[];
  edit?: 'remove' | 'add';
};
export type Case = {
  id: string;
  owner: string;
  source: string;
  basis: Basis;
  vectors: Vector[];
  faults: Fault[];
  assumptions?: unknown;
};
export type Packet = {
  id: string;
  vector: string;
  input: Record<string, unknown>;
  work: string;
  seed: string;
  variant: string;
};
export type Observation = {
  key: string;
  value: unknown;
  actor?: string;
  logicalMs?: number;
  generation?: number;
  turn?: number;
  kind?: string;
  causeIds?: string[];
  outcome?: string;
  raw?: unknown;
};
export type Sample = {
  events: Observation[];
  raw: Record<string, unknown>;
  records?: string[];
  blocked?: string;
  inconclusive?: string;
  failed?: string;
};
export type Difference = {
  assertion: string;
  id: string;
  vector: string;
  basis: Basis;
  owner: string;
  actor: string;
  generation: number;
  logicalMs: number;
  expected: unknown;
  observed: unknown;
  path: string;
  referenceEvent: string;
  candidateEvent: string;
};
export function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const fileDigest = async (file: string) => digest(await readFile(file));
export const json = (x: unknown) => JSON.stringify(x) + '\n';
export const lines = (rows: unknown[]) => rows.map(json).join('');
export const save = (file: string, data: unknown) =>
  writeFile(file, typeof data === 'string' ? data : json(data), { flag: 'wx', mode: 0o600 });
export const load = async (file: string): Promise<unknown> => JSON.parse(await readFile(file, 'utf8'));

/** Order object keys, never array items. Reject numbers JSON would silently turn into null. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value))
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(value[k]))
        .join(',') +
      '}'
    );
  if (typeof value === 'number') requireValue(Number.isFinite(value), 'Non-finite observation');
  requireValue(value === null || ['boolean', 'number', 'string'].includes(typeof value), 'Missing JSON value');
  return JSON.stringify(value);
}
export const identity = (value: unknown) => digest(canonical(value));

/** Both drivers receive the same external values. No behavior or reference result
 * is shared. Tokens within an input are stable and differ across seed or slot. */
export function stimulus(row: Case, vector: Vector, seed: string) {
  const input = JSON.parse(
    JSON.stringify(vector.input).replace(/__SEED(?:_(\d+))?__/g, (_, slot: string | undefined) =>
      slot ? digest(seed + '-' + slot).slice(0, 16) : seed,
    ),
  );
  return { id: row.id, vector: vector.name, input, seed };
}

/** Version the offline decision procedure separately from the candidate.
 * An old submission cannot be attributed to a changed scorer by renaming it. */
export async function evaluatorId() {
  const files = [
    'model.ts',
    'registry.ts',
    ...(await readdir(resolve(suite, 'verify')))
      .filter((name) => name.endsWith('.ts'))
      .sort()
      .map((name) => 'verify/' + name),
  ];
  return identity(await Promise.all(files.map(async (name) => [name, await fileDigest(resolve(suite, name))])));
}
