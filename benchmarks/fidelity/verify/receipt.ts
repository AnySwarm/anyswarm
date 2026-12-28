import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Manifest } from '../collect.ts';
import type { Captured } from '../process.ts';
import type { Lock } from '../registry.ts';
import {
  evaluatorId,
  stimulus,
  identity,
  isObject,
  lines,
  canonical,
  requireValue,
  digest,
  roster,
  type Case,
  type Side,
  type Vector,
  type Observation,
} from '../model.ts';
import { provenance } from './provenance.ts';
import { journal } from './compare.ts';

export type Index = {
  schema: 1;
  side: Side;
  records: Record<string, string>;
  evaluator: string;
  comparison: string | null;
};
export type Evidence = { manifest: Manifest; vectors: Map<string, Captured> };
const shaPattern = /^[a-f0-9]{64}$/;

export async function readOriginal(file: string, expected?: string) {
  const entry = await lstat(file);
  requireValue(
    entry.isFile() &&
      entry.nlink === 1 &&
      entry.size <= 128 * 1024 * 1024 &&
      (await realpath(file)) === resolve(file),
    'Evidence is not a regular private file',
  );
  const bytes = await readFile(file);
  requireValue(
    expected === undefined || (shaPattern.test(expected) && digest(bytes) === expected),
    'Original digest differs',
  );
  return bytes.toString('utf8');
}
export async function readIndex(directory: string, side: Side, pin?: string) {
  const bytes = await readOriginal(join(directory, 'index.json'), pin);
  const index: Index = JSON.parse(bytes);
  requireValue(
    index.schema === 1 &&
      index.side === side &&
      isObject(index.records) &&
      Object.entries(index.records).every(([id, h]) => roster.includes(id) && shaPattern.test(h)),
    'Invalid collection index',
  );
  requireValue(index.evaluator === (await evaluatorId()), 'Checker identity differs from the sealed collection');
  requireValue(
    index.comparison === null || (side === 'candidate' && shaPattern.test(index.comparison)),
    'Invalid reference receipt',
  );
  return { ...index, pin: digest(bytes) };
}

/** Check the original full records even when a presentation report says that
 * cleanup succeeded. The offline reader never imports the candidate SDK. */
function auditRecord(text: string) {
  const record = JSON.parse(text),
    report = record.report;
  requireValue(
    record.schemaVersion === 1 &&
      record.runId &&
      record.runId === report.runId &&
      report.execution === 'stopped' &&
      report.resources === 'released' &&
      report.evidence === 'complete' &&
      report.unresolved?.length === 0 &&
      record.source?.omitted === 0 &&
      record.source?.last === record.facts.length,
    'Unresolved or incomplete Run',
  );
  const dispatched = new Set<string>(),
    closed = new Set<string>(),
    leases = new Set<string>();
  const stopped = new Set<string>();
  let ended = false;
  const ids = new Set<string>();
  for (const [i, fact] of record.facts.entries()) {
    requireValue(
      fact.seq === i + 1 &&
        fact.id &&
        !ids.has(fact.id) &&
        Array.isArray(fact.causes) &&
        fact.causes.every((id: string) => ids.has(id)),
      'Broken Run causality',
    );
    ids.add(fact.id);
    if (fact.kind === 'activation.dispatched') dispatched.add(fact.subject.id);
    if (['activation.settled', 'activation.cancelled', 'activation.failed'].includes(fact.kind))
      closed.add(fact.subject.id);
    if (fact.kind === 'run.closed') ended = true;
    if (fact.kind === 'agent.ready') leases.add(fact.subject.id);
    if (fact.kind === 'agent.stopped') stopped.add(fact.subject.id);
    if (fact.kind === 'resource.released') {
      requireValue(stopped.has(fact.subject.id), 'Release without stop');
      leases.delete(fact.subject.id);
    }
  }
  requireValue(
    ended && dispatched.size && [...dispatched].every((id) => closed.has(id)) && !leases.size,
    'Incomplete terminal or lease evidence',
  );
}

function checkObservation(sample: Captured, v: Vector, side: Side) {
  requireValue(
    isObject(sample.raw) && Object.keys(sample.raw).length && Array.isArray(sample.events),
    'Missing raw observations',
  );
  const gaps = [sample.blocked, sample.inconclusive, sample.failed].filter((x) => x !== undefined);
  requireValue(
    gaps.length <= 1 && gaps.every((x) => typeof x === 'string' && x.length > 0),
    'Unexplained evidence gap',
  );
  if (gaps.length) return;
  const actual = sample.events.map((e) => e.key);
  requireValue(
    actual.length === v.checks.length &&
      new Set(actual).size === actual.length &&
      actual.every((key) => v.checks.includes(key)),
    'Incomplete or duplicate observation roster',
  );
  for (const event of sample.events) {
    requireValue(
      Object.hasOwn(event, 'value') &&
        [event.logicalMs, event.turn, event.generation].every(
          (n) => n === undefined || (Number.isSafeInteger(n) && n >= 0),
        ) &&
        [event.actor, event.kind, event.outcome].every(
          (t) => t === undefined || (typeof t === 'string' && t.length > 0),
        ),
      'Invalid observation metadata',
    );
    if (event.causeIds)
      requireValue(
        Array.isArray(event.causeIds) &&
          event.causeIds.every((id) => actual.indexOf(id) >= 0 && actual.indexOf(id) < actual.indexOf(event.key)),
        'Forward or missing causal link',
      );
  }
  if (side === 'ref') return;
  const runs = sample.records ?? [];
  const proof = sample.installation;
  requireValue(
    proof && proof.imports.includes('@anyswarm/core/analysis') && proof.checks.length === runs.length,
    'Absent installation proof',
  );
  if (!v.component)
    requireValue(
      runs.length > 0 && proof.imports.includes('@anyswarm/core/run'),
      'Program did not execute through the installed SDK',
    );
  for (const [i, bytes] of runs.entries()) {
    requireValue(proof.checks[i] === 'consistent' && typeof bytes === 'string', 'Inconsistent Run');
    auditRecord(bytes);
  }
}

export async function openEvidence(directory: string, index: Index, row: Case, lock: Lock): Promise<Evidence> {
  const side = index.side,
    folder = join(directory, row.id);
  const manifest: Manifest = JSON.parse(await readOriginal(join(folder, 'manifest.json'), index.records[row.id]));
  requireValue(
    manifest.id === row.id &&
      manifest.schema === 1 &&
      manifest.side === side &&
      manifest.evaluator === index.evaluator &&
      manifest.definition === identity(row) &&
      manifest.lock === identity(lock) &&
      manifest.spec === lock.spec.sha256 &&
      manifest.reference === (lock.upstream[row.id[0]]?.revision ?? null) &&
      manifest.source === row.source &&
      /^[a-f0-9]{40}$/.test(manifest.revision) &&
      shaPattern.test(manifest.driver) &&
      /^[a-f0-9]{8}$/.test(manifest.seed),
    'Evidence is for a different case, source, lock or input',
  );
  if (side === 'ref')
    requireValue(
      manifest.installation === null && manifest.variant === 'reference',
      'Unexpected reference origin',
    );
  else {
    const app = manifest.installation;
    requireValue(
      app &&
        app.candidate === manifest.revision &&
        shaPattern.test(app.archive) &&
        shaPattern.test(app.runtime) &&
        shaPattern.test(app.examples) &&
        shaPattern.test(app.inventory) &&
        typeof app.clean === 'boolean' &&
        (manifest.variant === 'default' || (row.id === 'L04' && manifest.variant === 'legacy-l2')),
      'Invalid deployed candidate',
    );
  }
  const expected = ['events.jsonl', 'inputs.jsonl', ...row.vectors.map((v) => 'observations/' + v.name + '.json')];
  requireValue(
    canonical(Object.keys(manifest.artifacts).sort()) === canonical(expected.sort()),
    'Missing evidence file',
  );
  const read = (file: string) => readOriginal(join(folder, file), manifest.artifacts[file]);
  const inputs = lines(row.vectors.map((v) => stimulus(row, v, manifest.seed)));
  requireValue((await read('inputs.jsonl')) === inputs, 'Different external stimulus');
  const vectors = new Map<string, Captured>();
  const observations = new Map<string, Observation[]>();
  for (const v of row.vectors) {
    const sample: Captured = JSON.parse(await read('observations/' + v.name + '.json'));
    checkObservation(sample, v, side);
    requireValue(
      canonical(provenance(sample, v)) === canonical(manifest.configuration[v.name]),
      'Configuration, membership or captured observations changed',
    );
    if (side === 'candidate' && row.id === 'G05' && !sample.blocked && !sample.inconclusive && !sample.failed)
      requireValue(
        sample.raw.archive === manifest.installation?.archive && typeof sample.raw.imageId === 'string',
        'Compiler used a different Worker',
      );
    if (
      side === 'candidate' &&
      row.id === 'X03' &&
      !sample.blocked &&
      !sample.inconclusive &&
      !sample.failed &&
      v.name !== 'P4'
    ) {
      const data = isObject(sample.raw.result) ? sample.raw.result : sample.raw;
      requireValue(
        isObject(data.workspace) &&
          data.workspace.candidateDigest === manifest.installation?.archive &&
          typeof data.workspace.imageId === 'string',
        'Worker image does not belong to this installation',
      );
    }
    vectors.set(v.name, sample);
    observations.set(v.name, sample.events);
  }
  requireValue(
    (await read('events.jsonl')) === lines(journal(side, row.id, observations)),
    'Observation journal changed',
  );
  return { manifest, vectors };
}
