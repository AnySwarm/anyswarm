import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { roster, requireValue, save, type Case } from '../benchmarks/fidelity/model.ts';
import { registry, checkSpec, readLock } from '../benchmarks/fidelity/registry.ts';
import { collect } from '../benchmarks/fidelity/collect.ts';
import { doctor } from '../benchmarks/fidelity/provision.ts';
import { assess } from '../benchmarks/fidelity/verify/proof.ts';
import { livePlan } from '../benchmarks/fidelity/live-plan.ts';

const text = { type: 'string' } as const;
const flag = { type: 'boolean' } as const;
const features: Record<string, string[]> = {
  list: ['check-spec'],
  doctor: [],
  reference: ['case', 'program', 'all', 'seed', 'out'],
  candidate: ['case', 'program', 'all', 'seed', 'out', 'archive', 'variant'],
  compare: ['reference', 'candidate', 'out', 'reference-pin', 'candidate-pin'],
  mutate: ['proof', 'out', 'reference-pin', 'candidate-pin'],
  verify: ['proof', 'out', 'strict', 'reference-pin', 'candidate-pin'],
  'live-plan': ['program', 'archive'],
};
function output(data: unknown) {
  console.log(JSON.stringify(data));
}

async function main() {
  const { values: v, positionals } = parseArgs({
    strict: true,
    allowPositionals: true,
    options: {
      'check-spec': text,
      offline: flag,
      case: text,
      program: text,
      all: flag,
      seed: text,
      out: text,
      variant: text,
      archive: text,
      reference: text,
      candidate: text,
      proof: text,
      strict: flag,
      'reference-pin': text,
      'candidate-pin': text,
    },
  });
  const mode = positionals[0];
  requireValue(
    positionals.length === 1 && Object.hasOwn(features, mode),
    'Choose ' + Object.keys(features).join(', '),
  );
  for (const key of Object.keys(v))
    requireValue(key === 'offline' || features[mode].includes(key), 'Inapplicable option ' + key);
  const lock = await readLock();
  if (mode === 'doctor') return output(await doctor(lock));
  if (mode === 'live-plan') {
    requireValue(v.archive, 'Provide --archive');
    return output(await livePlan(v.program?.split(',') ?? [], v.archive));
  }
  const table = await registry();
  if (mode === 'list') {
    if (v['check-spec']) await checkSpec(v['check-spec'], table);
    return output({
      total: roster.length,
      defined: table.size,
      cases: roster.map((id) => {
        const row = table.get(id);
        return {
          id,
          status: 'NOT_RUN',
          basis: row?.basis,
          source: row?.source,
          owner: row?.owner,
          vectors: row?.vectors.map((item) => ({
            name: item.name,
            checks: item.checks,
            component: item.component,
            local: item.local,
            requires: item.requires,
          })),
          faults: row?.faults.map((f) => f.name),
        };
      }),
    });
  }
  requireValue(v.out, 'Choose a new --out destination');
  const out = resolve(v.out);
  if (mode === 'reference' || mode === 'candidate') {
    requireValue(
      [v.case, v.program, v.all].filter(Boolean).length === 1,
      'Select one of --case, --program, --all',
    );
    const ids = v.case ? [v.case] : roster.filter((id) => v.all || id[0] === v.program);
    requireValue(ids.length && ids.every((id) => table.has(id)), 'Unknown or incomplete case selection');
    const variant = v.variant ?? (mode === 'candidate' ? 'default' : 'reference');
    requireValue(
      !v.variant || v.variant === 'default' || (v.variant === 'legacy-l2' && v.case === 'L04'),
      'Unsupported variant',
    );
    const seed = v.seed ?? '15abcdef';
    requireValue(/^[a-f0-9]{8}$/.test(seed), 'Provide an eight-digit lowercase hexadecimal seed');
    const result = await collect({
      side: mode === 'candidate' ? 'candidate' : 'ref',
      out,
      variant,
      seed,
      lock,
      rows: ids.map((id) => table.get(id) as Case),
      archive: v.archive,
    });
    output(result);
    if (result.gaps.length) process.exitCode = 2;
    return;
  }
  requireValue(mode === 'compare' || mode === 'mutate' || mode === 'verify', 'Unknown command');
  const dir = v.proof ? resolve(v.proof) : undefined;
  requireValue(
    mode === 'compare' ? v.reference && v.candidate : dir,
    'Provide both evidence folders or --proof as applicable',
  );
  const { report, exit } = await assess(table, lock, {
    mode,
    strict: v.strict,
    ref: dir ? join(dir, 'ref') : resolve(v.reference!),
    candidate: dir ? join(dir, 'candidate') : resolve(v.candidate!),
    negative: mode === 'mutate' ? out : dir ? join(dir, 'negative') : undefined,
    referencePin: v['reference-pin'],
    candidatePin: v['candidate-pin'],
  });
  if (mode === 'verify') await save(out, report);
  else {
    if (mode === 'compare') await mkdir(out, { mode: 0o700 });
    if (mode === 'compare')
      for (const finding of report.cases) await save(join(out, finding.id + '.json'), finding);
    await save(join(out, 'report.json'), report);
  }
  output({
    mode,
    exit,
    matched: report.matched,
    total: report.total,
    certified: report.certified,
    firstDifference: report.cases.find((c) => c.firstDifference)?.firstDifference,
    gaps: report.gaps,
    unmatched: report.cases.filter((c) => c.verdict !== 'PASS').map((c) => [c.id, c.verdict, c.reason]),
  });
  process.exitCode = exit;
}
main().catch((error) => {
  const missing = error?.code === 'ENOENT';
  output({
    error: missing ? 'Required files unavailable' : error instanceof Error ? error.message : 'Invalid input',
  });
  process.exitCode = missing ? 2 : 3;
});
