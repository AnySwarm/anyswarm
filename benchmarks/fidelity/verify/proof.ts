import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  stimulus,
  identity,
  canonical,
  roster,
  save,
  requireValue,
  type Case,
  type Difference,
  type Fault,
  type Observation,
  type Verdict,
} from '../model.ts';
import type { Lock } from '../registry.ts';
import type { Captured } from '../process.ts';
import { witness, UnsupportedObservation } from './witness.ts';
import { inject } from './mutation.ts';
import { compareVector } from './compare.ts';
import { openEvidence, readIndex, readOriginal, type Evidence } from './receipt.ts';

export type AuditOptions = {
  ref: string;
  candidate: string;
  mode: 'compare' | 'mutate' | 'verify';
  negative?: string;
  strict?: boolean;
  referencePin?: string;
  candidatePin?: string;
};
type VectorResult = {
  name: string;
  verdict: Verdict;
  assertions: string[];
  reason?: string;
  differences?: Difference[];
};
type Finding = {
  id: string;
  source: string;
  owner: string;
  verdict: Verdict;
  observations: VectorResult[];
  faults: { name: string; expected: string; caught: boolean; reason?: string }[];
  reason?: string;
  firstDifference?: Difference;
};

function errorCode(error: unknown) {
  if (error instanceof SyntaxError) return 'Malformed JSON';
  if (error instanceof Error && !('path' in error)) return error.message.slice(0, 256);
  return 'Missing or unreadable evidence';
}
const severity: Verdict[] = ['PASS', 'NOT_RUN', 'BLOCKED', 'INCONCLUSIVE', 'FAIL'];
function combine(values: Verdict[]): Verdict {
  return severity[Math.max(...values.map((v) => severity.indexOf(v)))];
}

/** Each counterexample includes the original normalized observation set for its
 * vector except for the prescribed wrong value. It has its own content digest.
 * The judge must reject the changed behavior, never merely a checksum error. */
async function faultCheck(options: AuditOptions, row: Case, f: Fault, ref: Evidence, app: Evidence) {
  const v = row.vectors.find((v) => v.name === f.vector)!;
  const original = app.vectors.get(f.vector)!;
  const refEvents = ref.vectors.get(f.vector)!.events;
  const changed = structuredClone(original);
  if (f.raw) changed.raw = inject(original.raw, f) as Captured['raw'];
  else {
    const wrong = changed.events.find((e) => e.key === f.key)!;
    wrong.value = inject(wrong.value, f);
  }
  requireValue(identity(original) !== identity(changed), 'Mutation had no effect');
  const folder = join(options.negative!, row.id, f.name);
  const file = join(folder, 'observations.json');
  const resultFile = join(folder, 'result.json');
  const sample = {
    parent: identity(original),
    ref: identity(refEvents),
    vector: v.name,
    definition: identity(row),
    ...changed,
  };
  const seal = identity(sample);
  if (options.mode === 'mutate') {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await save(file, sample);
  }
  const evidence = JSON.parse(await readOriginal(file)) as Captured;
  requireValue(identity(evidence) === seal, 'Mutation differs from the registered change');
  const actual = compareVector(row, v, refEvents, evidence.events).map((d) => d.assertion);
  if (f.raw) {
    try {
      witness(row.id, v, stimulus(row, v, app.manifest.seed).input, evidence);
    } catch (error) {
      if (!(error instanceof UnsupportedObservation)) throw error;
      actual.push(error.key);
    }
  }
  const caught = actual.length === 1 && actual[0] === f.key;
  const result = { seal, caught, expected: f.key, actual, layer: f.raw ? 'raw' : 'event' };
  if (options.mode === 'mutate') await save(resultFile, result);
  else
    requireValue(
      canonical(JSON.parse(await readOriginal(resultFile))) === canonical(result),
      'Negative conclusion does not match observations',
    );
  return { name: f.name, expected: f.key, caught };
}

async function judge(options: AuditOptions, row: Case, ref: Evidence, app: Evidence): Promise<Finding> {
  const observations: VectorResult[] = [];
  const faults: Finding['faults'] = [];
  requireValue(
    ref.manifest.artifacts['inputs.jsonl'] === app.manifest.artifacts['inputs.jsonl'],
    'Different input identities',
  );
  for (const v of row.vectors) {
    const a = ref.vectors.get(v.name)!,
      b = app.vectors.get(v.name)!;
    const problem = a.failed ?? b.failed ?? a.blocked ?? b.blocked ?? a.inconclusive ?? b.inconclusive;
    if (problem) {
      observations.push({
        name: v.name,
        verdict: a.failed || b.failed ? 'FAIL' : a.blocked || b.blocked ? 'BLOCKED' : 'INCONCLUSIVE',
        reason: problem,
        assertions: v.checks,
      });
      continue;
    }
    const differences = compareVector(row, v, a.events, b.events);
    if (!differences.length) {
      try {
        witness(row.id, v, stimulus(row, v, app.manifest.seed).input, b);
      } catch (error) {
        observations.push({
          name: v.name,
          verdict: error instanceof UnsupportedObservation ? 'FAIL' : 'INCONCLUSIVE',
          reason: errorCode(error),
          assertions: v.checks,
        });
        continue;
      }
    }
    observations.push({
      name: v.name,
      verdict: differences.length ? 'FAIL' : 'PASS',
      assertions: v.checks,
      differences,
    });
  }
  let verdict = combine(observations.map((v) => v.verdict));
  if (options.mode !== 'compare') {
    for (const fault of row.faults) {
      const base = observations.find((t) => t.name === fault.vector)!;
      if (base.verdict !== 'PASS') {
        faults.push({
          name: fault.name,
          expected: fault.key,
          caught: false,
          reason: 'Positive control unavailable',
        });
        continue;
      }
      try {
        const result = await faultCheck(options, row, fault, ref, app);
        faults.push(result);
        if (!result.caught) verdict = 'FAIL';
      } catch (error) {
        faults.push({ name: fault.name, expected: fault.key, caught: false, reason: errorCode(error) });
        verdict = combine([verdict, 'INCONCLUSIVE']);
      }
    }
  }
  const first = observations.flatMap((v) => v.differences ?? [])[0];
  return {
    id: row.id,
    source: row.source,
    owner: row.owner,
    verdict,
    observations,
    faults,
    ...(first && { firstDifference: first }),
  };
}

export async function assess(table: Map<string, Case>, lock: Lock, options: AuditOptions) {
  const refIndex = await readIndex(options.ref, 'ref', options.referencePin);
  const appIndex = await readIndex(options.candidate, 'candidate', options.candidatePin);
  const ids = roster.filter((id) => options.strict || id in refIndex.records || id in appIndex.records);
  requireValue(ids.length, 'Empty comparison');
  if (options.mode !== 'compare') requireValue(options.negative, 'Missing counterexample directory');
  if (options.mode === 'mutate') await mkdir(options.negative!, { mode: 0o700 });
  const cases: Finding[] = [];
  const installs = new Set<string>(),
    programs = new Set<string>();
  let archive: string | undefined;
  let clean = true;
  for (const id of ids) {
    const row = table.get(id);
    requireValue(row, 'Unknown case ' + id);
    const base = { id, owner: row.owner, source: row.source, observations: [], faults: [] };
    if (!refIndex.records[id] || !appIndex.records[id]) {
      cases.push({ ...base, verdict: 'NOT_RUN', reason: 'Missing one or both collection entries' });
      continue;
    }
    try {
      const ref = await openEvidence(options.ref, refIndex, row, lock);
      const app = await openEvidence(options.candidate, appIndex, row, lock);
      const install = app.manifest.installation!;
      if (options.strict)
        requireValue(ref.manifest.revision === app.manifest.revision, 'Different source revisions');
      if ([...app.vectors.values()].some((v) => v.records?.length)) programs.add(id[0]);
      installs.add(identity(install));
      archive ??= install.archive;
      if (!install.clean || install.candidate !== install.sources) clean = false;
      if (options.mode === 'verify' && app.manifest.variant !== 'default')
        throw Error('Historical controls cannot certify a reference Program');
      cases.push(await judge(options, row, ref, app));
    } catch (error) {
      cases.push({ ...base, verdict: 'INCONCLUSIVE', reason: errorCode(error) });
    }
  }
  const gaps: string[] = [];
  if (installs.size !== 1) gaps.push('A single candidate installation was not established');
  if (options.strict && appIndex.comparison !== refIndex.pin)
    gaps.push('Reference was not sealed before this candidate');
  if (options.strict && programs.size !== 8) gaps.push('Missing installed Host execution in one or more groups');
  if (options.strict && !clean) gaps.push('Candidate build was dirty or stale');
  const pass = cases.filter((c) => c.verdict === 'PASS').length;
  const failure = cases.some((c) => c.verdict === 'FAIL') || installs.size > 1;
  const complete = pass === ids.length && !gaps.length;
  const report = {
    schema: 1,
    mode: options.mode,
    strict: !!options.strict,
    referencePin: refIndex.pin,
    candidatePin: appIndex.pin,
    archive: archive ?? null,
    evaluator: refIndex.evaluator,
    certified: options.mode === 'verify' && !!options.strict && complete,
    matched: pass,
    total: ids.length,
    gaps,
    cases: cases.map((c) => ({
      ...c,
      observations: c.observations.map((o) => {
        const row = table.get(c.id)!;
        const v = row.vectors.find((v) => v.name === o.name)!;
        return {
          ...o,
          basis: Object.fromEntries(o.assertions.map((k) => [k, v.local?.includes(k) ? 'local' : row.basis])),
        };
      }),
    })),
  };
  return { report, exit: failure ? 1 : complete ? 0 : 2 };
}
