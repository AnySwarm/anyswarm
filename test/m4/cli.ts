import { readFileSync } from 'node:fs';
import { checkConfig, defaults, faults, variants, type Config } from './protocol.js';
import { summarize, verify, type Evaluation } from './report.js';

const options = new Map<string, keyof Config>([
  ['--readers', 'readers'], ['--changes', 'changes'], ['--permits', 'permits'],
  ['--slow-ms', 'slowMs'], ['--trials', 'trials'],
]);

function parse(args: string[]) {
  const config = { ...defaults };
  const used = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = options.get(args[i]);
    if (!key || used.has(key) || !/^\d+$/.test(args[i + 1])) throw Error('Invalid option ' + args[i]);
    used.add(key);
    config[key] = Number(args[i + 1]);
  }
  checkConfig(config);
  return config;
}

async function main(args: string[]) {
  if (args[0] === '--verify') {
    if (args.length !== 2) throw Error('Expected --verify <report.json>');
    const checked = verify(JSON.parse(readFileSync(args[1], 'utf8')));
    console.log(JSON.stringify(checked));
    if (!checked.valid) process.exitCode = 1;
    return;
  }
  const config = parse(args);
  const { runSample } = await import('./subjects.js');
  const { commit, dirty } = JSON.parse(readFileSync(new URL('../../scripts/build-provenance.json', import.meta.url), 'utf8'));
  const startedAt = new Date().toISOString();
  const samples = [];
  for (let trial = 0; trial < config.trials; trial++) {
    for (const [scenario, fault] of faults.entries()) {
      // Rotate deterministic execution order across scenarios and repeated trials.
      for (let i = 0; i < variants.length; i++) {
        const variant = variants[(i + trial + scenario) % variants.length];
        samples.push(await runSample(config, variant, fault, trial));
      }
    }
  }
  const report: Evaluation = {
    schemaVersion: 1,
    provenance: { node: process.version, platform: process.platform, commit, dirty, startedAt, endedAt: new Date().toISOString() },
    config, samples, summary: summarize(config, samples),
  };
  console.log(JSON.stringify(report));
  if (!report.summary.valid) process.exitCode = 1;
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : 'Evaluation failed');
  process.exitCode = 1;
});
