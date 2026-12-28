import { readFile, realpath, lstat, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type Case,
  type Vector,
  counts,
  suite,
  requireValue,
  isObject,
  load,
  digest,
  roster,
  root,
} from './model.ts';

type CodeReference = {
  url: string;
  revision: string;
  tree: string;
  files: Record<string, string>;
  prepare: string;
};
export type Lock = {
  schema: 1;
  spec: { revision: string; sha256: string; ownerSha256: string };
  layers: {
    pi: string;
    codex: string;
    nativeSha256: string;
    images: Record<string, string>;
    localRecipes: string[];
  };
  pastel: {
    repository: string;
    reference: string;
    task: string;
    files: Record<string, string>;
    checks: { branch: string; local: string; hf: string }[];
  };
  baseline: string;
  upstream: Record<string, CodeReference>;
  public: { key: string; url: string; sha256: string }[];
};

const safe = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(s);
const requiredString = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
function unique(names: string[], location: string) {
  requireValue(
    names.length && names.every(safe) && new Set(names).size === names.length,
    'Expected distinct nonempty identifiers in ' + location,
  );
}
const cases = join(suite, 'cases');
export const lockFile = join(suite, 'references.lock.json');
export const specFile = join(root, 'docs/designs/swarm-program/M1.5.md');

export async function readLock(): Promise<Lock> {
  const lock = (await load(lockFile)) as Lock;
  requireValue(lock.schema === 1 && /^[a-f0-9]{64}$/.test(lock.spec.sha256), 'Invalid reference lock');
  for (const g of ['L', 'A']) {
    const ref = lock.upstream[g];
    requireValue(
      ref &&
        /^[a-f0-9]{40}$/.test(ref.revision) &&
        /^[a-f0-9]{40}$/.test(ref.tree) &&
        Object.keys(ref.files).length > 0 &&
        Object.values(ref.files).every((h) => /^[a-f0-9]{64}$/.test(h)),
      'Invalid code reference ' + g,
    );
  }
  requireValue(
    lock.public.length >= 5 &&
      lock.public.every((x) => x.url.startsWith('https://') && /^[a-f0-9]{64}$/.test(x.sha256)),
    'Invalid publication reference',
  );
  requireValue(
    lock.layers.nativeSha256.length === 64 &&
      Object.values(lock.layers.images).every((x) => /^sha256:[a-f0-9]{64}$/.test(x)),
    'Invalid deployment lock',
  );
  requireValue(
    lock.pastel.checks.length === 11 && lock.pastel.checks.every((b) => b.local === b.hf && b.hf.length === 64),
    'Pastel task data has not been cross-checked',
  );
  return lock;
}

export function checkDefinition(row: Case) {
  requireValue(
    roster.includes(row.id) && requiredString(row.source) && requiredString(row.owner),
    'Invalid reference entry',
  );
  const expected =
    'XB'.includes(row.id[0]) || ['G07', 'R06', 'T08'].includes(row.id)
      ? 'local'
      : 'LA'.includes(row.id[0])
        ? 'upstream'
        : 'public';
  requireValue(row.basis === expected, 'Undeclared change of evidence basis for ' + row.id);
  unique(
    row.vectors.map((v) => v.name),
    row.id,
  );
  for (const v of row.vectors) {
    unique(v.checks, row.id + '/' + v.name);
    requireValue(isObject(v.input), 'Missing input for ' + row.id + '/' + v.name);
    for (const key of [...(v.local ?? []), ...(v.numeric ?? [])])
      requireValue(v.checks.includes(key), 'Unknown sub-assertion ' + key);
    requireValue(!v.numeric?.length || row.id[0] === 'S', 'Tolerance is restricted to ScaleMAS');
  }
  unique(
    row.faults.map((f) => f.name),
    row.id + ' negative controls',
  );
  for (const f of row.faults) {
    if (f.raw) requireValue(!!f.path, 'Missing raw evidence coordinate');
    if (f.path)
      requireValue(
        f.path.length &&
          f.path.every((k) =>
            typeof k === 'number'
              ? Number.isSafeInteger(k) && k >= 0
              : safe(k) && !['__proto__', 'constructor', 'prototype'].includes(k),
          ),
        'Invalid semantic fault coordinate',
      );
    if (f.edit) requireValue(!!f.path && ['add', 'remove'].includes(f.edit), 'Invalid fault edit');
    const v = row.vectors.find((v) => v.name === f.vector);
    requireValue(
      v && v.checks.includes(f.key) && Object.hasOwn(f, 'value'),
      'Invalid negative ' + row.id + '/' + f.name,
    );
  }
  if (['L18', 'A11', 'A16', 'G06', 'R04', 'T09'].includes(row.id)) {
    requireValue(
      row.vectors.some((v) => v.local?.length),
      'Missing local probe classification for ' + row.id,
    );
  }
}

export async function registry() {
  const table = new Map<string, Case>();
  for (const filename of (await readdir(cases)).sort().filter((f) => f.endsWith('.json'))) {
    requireValue(
      /^[A-Z]\.json$/.test(filename) && Object.hasOwn(counts, filename[0]),
      'Unknown registry ' + filename,
    );
    const rows = (await load(join(cases, filename))) as Case[];
    requireValue(Array.isArray(rows), 'Case definitions must be an array');
    for (const row of rows) {
      requireValue(row.id[0] === filename[0] && !table.has(row.id), 'Duplicate or misplaced ID ' + row.id);
      for (const v of row.vectors) {
        if (v.file !== undefined) {
          requireValue(
            !Object.hasOwn(v, 'input') &&
              v.file.startsWith(row.id + '/') &&
              /^[A-Z]\d\d\/[a-zA-Z0-9_-]+\.json$/.test(v.file),
            'Invalid vector file',
          );
          const file = join(cases, v.file);
          requireValue(
            (await realpath(file)) === file && (await lstat(file)).isFile(),
            'Invalid vector file type',
          );
          v.input = (await load(file)) as Vector['input'];
        }
        if (Object.hasOwn(v.input, 'id')) {
          requireValue(v.input.id === row.id, 'Misdirected stimulus');
          delete v.input.id;
        }
      }
      for (const v of row.vectors) v.requires = dependencies(row.id, v);
      checkDefinition(row);
      table.set(row.id, row);
    }
  }
  return table;
}

export function referenceDriver(group: string) {
  const drivers = ['py', 'mjs'].map((ext) => join(suite, 'reference', group + '.' + ext)).filter(existsSync);
  requireValue(drivers.length === 1, 'Missing or ambiguous reference driver for ' + group);
  return drivers[0];
}

export async function checkSpec(file: string, table: Map<string, Case>) {
  const spec = await readFile(resolve(file), 'utf8'),
    lock = await readLock();
  const ids = Array.from(spec.matchAll(/^- \[[ xX]\] \*\*([A-Z]\d{2})\s+/gm), (m) => m[1]);
  unique(ids, 'specification');
  const missing = roster.filter((id) => !ids.includes(id) || !table.has(id));
  requireValue(
    !missing.length && ids.length === roster.length && table.size === roster.length,
    'Specification coverage mismatch. Missing ' + missing.join(','),
  );
  requireValue(
    [lock.spec.sha256, lock.spec.ownerSha256].includes(digest(spec)),
    'Unreviewed specification revision',
  );
  for (const group of Object.keys(counts)) {
    const ref = referenceDriver(group);
    const app = join(suite, 'candidate', group + '.ts');
    for (const name of [app, ref]) {
      const code = await readFile(name, 'utf8');
      requireValue(
        code.trim().length > 100 &&
          (/\.py$/.test(name) ? /\b(?:def\s+\w+|execute)\(/ : /\b(?:function|const)\s+run\b/).test(code),
        'Missing driver entry point ' + group,
      );
    }
  }
}

export function dependencies(id: string, v: Vector) {
  const keys = new Set<string>(['node24', ...(v.requires ?? [])]);
  const add = (...names: string[]) => {
    for (const name of names) keys.add(name);
  };
  if (!'XB'.includes(id[0])) add('python');
  if ('AGLX'.includes(id[0])) add('git');
  if (id.startsWith('L')) {
    add('legion', 'legionPython');
    if (v.name === 'nativeWorkers') add('docker', 'compose', 'legionPi', 'piModule');
  }
  if (id.startsWith('A')) {
    add('agensh', 'agenshPython');
    if (['A02', 'A05', 'A11', 'A16'].includes(id)) add('npmCache');
    if (
      ['A02', 'A03', 'A04', 'A06', 'A07', 'A08', 'A09', 'A10', 'A11', 'A13', 'A16'].includes(id) ||
      ['rotation-admission', 'frozen-tree'].includes(v.name)
    )
      add('docker', 'mysql');
    if (['A11', 'A13', 'A16'].includes(id) || ['rotation-admission', 'frozen-tree'].includes(v.name))
      add('gitea', 'mattermost', 'retiredPlugin');
    if (['A11', 'A16'].includes(id)) add('neutral');
  }
  if ((id === 'X03' && v.name !== 'P4') || id === 'G05') add('docker', 'workerImage');
  if (id === 'X03' && v.name === 'P5') add('opensandbox');
  if (id === 'G05') add('neutral');
  if (id === 'X03' && v.name === 'P4') add('worktree', 'native-codex');
  if (['A03', 'A04', 'A11', 'A16', 'S06', 'T04', 'T05', 'T06', 'T07'].includes(id)) add('native-codex');
  return [...keys].sort();
}
