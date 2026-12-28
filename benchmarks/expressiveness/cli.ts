import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { expect } from './checks/types.js';
import { evaluate } from './products.js';
import { freeze, registration } from './registry.js';
import type { Deployment } from './runner.js';
import { loadSample, record } from './seal.js';
import { verifyCase } from './verify.js';

const { values, positionals } = parseArgs({
  options: {
    root: { type: 'string' }, pin: { type: 'string' }, first: { type: 'string' }, profile: { type: 'string' },
    case: { type: 'string' }, seal: { type: 'string' }, upstream: { type: 'string' },
    python: { type: 'string' }, 'harness-images': { type: 'string' },
  }, allowPositionals: true, strict: true,
});
const action = positionals[0];
expect(positionals.length === 1 && values.root && ['freeze','run','evaluate','verify'].includes(action),
  'Use freeze, run, evaluate or verify with --root. See the experiment guide.');
const root = resolve(values.root);
const consumer = resolve(import.meta.dirname, '../..');
const output = (result: unknown) => console.log(JSON.stringify(result));
async function profile(): Promise<Deployment> {
  expect(values.profile, 'Use --profile with a private operator module');
  return (await import(pathToFileURL(resolve(values.profile)).href)).default;
}

if (action === 'freeze') {
  expect(values.first, 'Provide the first unused EXP identifier with --first');
  output(await freeze(consumer, root, values.first, await profile()));
} else {
  expect(values.pin, 'Provide the independently registered SHA-256 with --pin');
  const r = await registration(consumer, root, values.pin);
  const selected = r.trials.filter(t => !values.case || t.plan.id === values.case);
  expect(selected.length && (!values.seal || selected.length === 1), 'Select a registered case');
  const config = values.upstream ? {
    python: values.python ?? join(resolve(values.upstream), '.venv/bin/python'),
    upstream: resolve(values.upstream), harnessImages: values['harness-images'],
  } : undefined;
  if (action === 'verify') {
    expect(!values.profile, 'Offline verification never takes model credentials');
    const cases = [];
    for (const trial of selected) {
      cases.push(await verifyCase(join(root, trial.plan.id), trial, r.install.archive, config, values.seal));
    }
    const contention = cases.some(t => t.contention);
    const passed = cases.filter(row => row.verdict === 'PASS').length;
    const complete = passed === cases.length && (!!values.case || contention);
    const traffic = selected[0].route.traffic;
    output({ traffic, complete, passed, acceptedModelSamples: traffic === 'model' ? passed : 0, total: cases.length, ...(values.case ? {} : { naturalGitContention: contention }), cases });
    if (!complete) process.exitCode = 1;
  } else {
    expect(selected.length === 1, 'Use one explicit --case per command');
    const entry = selected[0];
    if (action === 'run') output(await record(root, entry, r, await profile()));
    else {
      expect(config && !values.profile, 'Provide --upstream to evaluate frozen sources without model access');
      const directory = join(root, entry.plan.id);
      const { sample } = await loadSample(directory, entry, values.seal);
      const rows = await evaluate(sample, directory, config);
      output(rows);
      if (rows.some(row => !row.original)) process.exitCode = 1;
    }
  }
}
