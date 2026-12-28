import { mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  evaluatorId,
  stimulus,
  type Case,
  type Observation,
  type Side,
  identity,
  fileDigest,
  lines,
  requireValue,
  root,
  save,
} from './model.ts';
import { drive, type Captured } from './process.ts';
import { checkSource } from './provision.ts';
import { type Lock, referenceDriver } from './registry.ts';
import { inventory, stage, type Installation } from './stage.ts';
import { provenance } from './verify/provenance.ts';
import { journal } from './verify/compare.ts';

export type Capture = {
  side: Side;
  rows: Case[];
  out: string;
  seed: string;
  lock: Lock;
  variant: string;
  archive?: string;
};
export type Manifest = {
  schema: 1;
  id: string;
  side: Side;
  variant: string;
  source: string;
  revision: string;
  driver: string;
  seed: string;
  started: string;
  spec: string;
  lock: string;
  definition: string;
  installation: Installation | null;
  reference: string | null;
  artifacts: Record<string, string>;
  evaluator: string;
  closed: string;
  configuration: Record<string, ReturnType<typeof provenance>>;
};

export async function collect({ side, rows, out, seed, lock, variant, archive }: Capture) {
  const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const evaluator = await evaluatorId();
  // The coordinator sees a sibling index digest only. Neither the calibration
  // results nor this digest are passed into the installed consumer process.
  const comparison =
    side === 'candidate' ? await fileDigest(join(out, '../ref/index.json')).catch(() => null) : null;
  const records: Record<string, string> = {};
  const gaps: { id: string; vector: string; reason: string }[] = [];
  const problems = new Map<string, string | undefined>();
  requireValue(side === 'candidate' ? !!archive : !archive, 'Exactly the candidate requires an archive');
  await mkdir(out, { mode: 0o700 });
  const project = archive ? await stage(archive) : undefined;
  try {
    for (const row of rows) {
      const group = row.id[0],
        started = new Date().toISOString();
      const folder = join(out, row.id);
      const driver = project
        ? join(project.base, 'benchmarks/fidelity/candidate', group + '.js')
        : referenceDriver(group);
      const driverDigest = await fileDigest(driver);
      if (!project && !problems.has(group)) problems.set(group, await checkSource(group, lock));
      const problem = problems.get(group);
      await mkdir(join(folder, 'observations'), { recursive: true, mode: 0o700 });
      const artifacts: Record<string, string> = {};
      const freeze = async (file: string, value: unknown) => {
        await save(join(folder, file), value);
        artifacts[file] = await fileDigest(join(folder, file));
      };
      const vectors = new Map<string, Observation[]>();
      const configuration: Manifest['configuration'] = {};
      await freeze('inputs.jsonl', lines(row.vectors.map((v) => stimulus(row, v, seed))));
      for (const v of row.vectors) {
        const result: Captured = problem
          ? { events: [], blocked: problem, raw: { problem } }
          : await drive(side, row, v, seed, variant, project?.base);
        const reason = result.blocked ?? result.inconclusive ?? result.failed;
        if (reason) gaps.push({ id: row.id, vector: v.name, reason });
        await freeze('observations/' + v.name + '.json', result);
        configuration[v.name] = provenance(result, v);
        vectors.set(v.name, result.events);
      }
      await freeze('events.jsonl', lines(journal(side, row.id, vectors)));
      const manifest: Manifest = {
        schema: 1,
        id: row.id,
        side,
        variant,
        seed,
        revision,
        started,
        closed: new Date().toISOString(),
        evaluator,
        configuration,
        source: row.source,
        driver: driverDigest,
        spec: lock.spec.sha256,
        lock: identity(lock),
        definition: identity(row),
        artifacts,
        installation: project?.install ?? null,
        reference: lock.upstream[group]?.revision ?? null,
      };
      requireValue((await fileDigest(driver)) === driverDigest, 'Driver changed during collection');
      await save(join(folder, 'manifest.json'), manifest);
      records[row.id] = await fileDigest(join(folder, 'manifest.json'));
    }
    if (project)
      requireValue(
        (await inventory(project.base)) === project.install.inventory,
        'A driver modified the staged consumer',
      );
    for (const [group, problem] of problems)
      if (!problem) requireValue(!(await checkSource(group, lock)), 'Reference changed during collection');
    requireValue((await evaluatorId()) === evaluator, 'Checker changed during collection');
    const index = { schema: 1, side, records, evaluator, comparison };
    await save(join(out, 'index.json'), index);
    return {
      side,
      ids: Object.keys(records),
      pin: await fileDigest(join(out, 'index.json')),
      gaps,
      installation: project?.install ?? null,
    };
  } finally {
    if (project) await rm(project.base, { recursive: true, force: true });
  }
}
