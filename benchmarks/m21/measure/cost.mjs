import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { options, environment, distribution, baselineRevision, sha } from './common.mjs';
const arg = options(process.argv.slice(2));
for (const key of ['baseline', 'candidate', 'output']) assert.ok(arg[key], 'Required --' + key);
const rounds = Number(arg.rounds ?? 5), sizes = (arg.sizes ?? '1,8,32').split(',').map(Number);
assert.ok(rounds >= 5 && Number.isSafeInteger(rounds), 'At least five interleaved rounds required');
assert.ok(sizes.every(x => Number.isSafeInteger(x) && x > 0 && x <= 32));
const suites = (arg.suites ?? 'workspace,observation').split(',');
assert.ok(suites.every(x => ['workspace', 'observation'].includes(x)));
const output = resolve(arg.output);
await mkdir(output, { recursive: false, mode: 0o700 });
const script = fileURLToPath(new URL('./cost-worker.mjs', import.meta.url));
const configurations = [];
for (const phase of ['cold', 'steady']) {
  if (suites.includes('workspace')) for (const members of sizes) for (const kind of ['empty', 'git']) for (const lifecycle of ['reuse', 'churn']) configurations.push({ suite: 'workspace', phase, members, kind, lifecycle });
  if (suites.includes('observation')) for (const observers of ['0', 'full', '1', '8', '32']) configurations.push({ suite: 'observation', phase, observers, reads: 8192 });
}
// Separate archive-capacity check; never mix it into the fixed 8,192-read distribution.
if (suites.includes('observation')) configurations.push({ suite: 'observation', phase: 'boundary', observers: 'full', reads: 65537 });
const methodology = { schema: 1, issue: 417, design: '8cfa53c372736c932e8a9f2be5875cc6a5c4b4f0', baselineRevision, environment: environment(), rounds, sizes, configurations, scripts: {} };
for (const name of ['common.mjs', 'cost.mjs', 'cost-worker.mjs']) methodology.scripts[name] = sha(await readFile(new URL(name, import.meta.url)));
await writeFile(join(output, 'methodology.json'), JSON.stringify(methodology, null, 2));
function child(side, config, directory) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [script, '--package', resolve(arg[side]), '--directory', directory, '--config', JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory } });
    let stdout = '', stderr = '';
    child.stdout.on('data', x => { stdout += x; }); child.stderr.on('data', x => { stderr += x; });
    child.on('error', reject);
    const timer = setTimeout(() => child.kill('SIGKILL'), 360000);
    child.on('close', async code => {
      clearTimeout(timer);
      try {
        await writeFile(join(directory, 'stderr.txt'), stderr);
        if (code !== 0) throw Error('Worker failed: ' + side + ' ' + JSON.stringify(config) + ' (see private stderr)');
        resolveResult(JSON.parse(stdout));
      } catch (error) { reject(error); }
    });
  });
}
const rows = [], comparisons = [];
for (let round = 0; round < rounds; round++) {
  for (const [index, config] of configurations.entries()) {
    // One separate correctness probe per build. This is not a timing distribution.
    if (round && config.phase === 'boundary') continue;
    const pair = {};
    for (const side of round % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline']) {
      const directory = join(output, `${round}-${index}-${side}`); await mkdir(directory, { mode: 0o700 });
      const sample = await child(side, config, directory);
      const row = { round, index, side, ...sample }; rows.push(row); pair[side] = row;
      await writeFile(join(directory, 'sample.json'), JSON.stringify(row));
      process.stderr.write(`round ${round + 1}/${rounds}, configuration ${index + 1}/${configurations.length}, ${side}: complete\n`);
    }
    // The SDK's report cannot certify the actual operation count or payload.
    const independentEqual = JSON.stringify(pair.baseline.independent) === JSON.stringify(pair.candidate.independent);
    comparisons.push({ round, config, independentEqual, baselineVerification: pair.baseline.record.verification, candidateVerification: pair.candidate.record.verification, baselineEvidence: pair.baseline.record.report.evidence, candidateEvidence: pair.candidate.record.report.evidence });
    assert.ok(independentEqual, 'Independent boundary mismatch; preserve failed evidence before diagnosing');
  }
}
await writeFile(join(output, 'samples.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
const groups = [];
for (const [index, config] of configurations.entries()) for (const side of ['baseline', 'candidate']) {
  const selected = rows.filter(row => row.index === index && row.side === side);
  const invocations = selected.flatMap(row => row.invokeLatencyMs ?? []);
  groups.push({ config, side, totalMs: distribution(selected.map(x => x.elapsedMs)), loadMs: distribution(selected.map(x => x.loadMs)), cpuUserMicros: distribution(selected.map(x => x.cpu.user)), cpuSystemMicros: distribution(selected.map(x => x.cpu.system)), peakRssKiB: distribution(selected.map(x => x.processPeakRssKiB)), exportMs: distribution(selected.map(x => x.record.export.elapsedMs)), exportBytes: distribution(selected.map(x => x.record.export.bytes)), invokeLatencyMs: distribution(invocations), observationLatencyMs: distribution(selected.flatMap(x => (x.observers ?? []).flatMap(o => o.latencyMs))), observerReturned: selected.map(x => (x.observers ?? []).map(o => o.count)), stages: Object.fromEntries(['prepare', 'stop', 'freeze', 'publish', 'release'].map(stage => [stage, distribution(selected.flatMap(x => (x.trace ?? []).filter(t => t.stage === stage).map(t => t.elapsedMs)))])) });
}
await writeFile(join(output, 'comparison.json'), JSON.stringify({ schema: 1, scope: 'offline SDK/adapter controlled cost; no native/model/Judge measurement', comparisons, groups }, null, 2));
