// Registration belongs to the caller. This command never loads a model route.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { cpus, arch, platform, release } from 'node:os';
import { sameWork, summarize } from './compare.mjs';
const execute = promisify(execFile);
const arg = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  assert.ok(/^--(archive|sha256|out|rounds|programs)$/.test(key) && value !== undefined, 'Invalid command option');
  assert.ok(!Object.hasOwn(arg, key.slice(2)), 'Repeated option');
  arg[key.slice(2)] = value;
}
assert.ok(arg.archive && arg.sha256 && arg.out, 'Required --archive --sha256 --out');
assert.match(arg.sha256, /^[0-9a-f]{64}$/);
const archive = resolve(arg.archive), output = resolve(arg.out), rounds = Number(arg.rounds ?? 5);
assert.ok(Number.isSafeInteger(rounds) && rounds >= 5 && rounds <= 20, 'Use five to twenty pairs');
const programs = (arg.programs ?? 'T,S').split(',');
assert.ok(programs.length && new Set(programs).size === programs.length && programs.every(p => ['T', 'S'].includes(p)));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(await readFile(archive)), arg.sha256, 'Archive mismatch');
await mkdir(output, { recursive: false, mode: 0o700 });
const stage = join(output, 'consumer');
await mkdir(stage, { mode: 0o700 });
await copyFile(archive, join(stage, 'candidate.tgz'));
await writeFile(join(stage, 'package.json'), '{"type":"module","private":true}');
const privateHome = join(stage, 'home'); await mkdir(privateHome);
const { stdout, stderr } = await execute('npm', ['install', './candidate.tgz', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: stage, timeout: 60000, env: { PATH: process.env.PATH, HOME: privateHome, npm_config_cache: join(privateHome, 'cache') } });
await writeFile(join(output, 'install.log'), stdout + stderr);
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const packageRoot = join(stage, 'node_modules/@anyswarm/core');
const pin = { schema: 1, traffic: 'controlled', archiveSha256: arg.sha256, rounds, programs, modelRequests: 0,
  environment: { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model }, scripts: {},
  phase: { cold: 'Fresh process, no OS-cache eviction', steady: 'One complete warmup in same process, then fresh Host and native children' },
  scope: 'Installed candidate with four fixed local protocol clients. Semantic controls only. Does not characterize historical model traffic.' };
for (const name of ['worker.mjs', 'native.mjs', 'collector.mjs', 'compare.mjs', 'run.mjs']) pin.scripts[name] = sha(await readFile(new URL(name, import.meta.url)));
await writeFile(join(output, 'methodology.json'), JSON.stringify(pin, null, 2) + '\n');
const results = [], pairs = [];
for (const program of programs) for (const phase of ['cold', 'steady']) for (let round = 0; round < rounds; round++) {
  const pair = {};
  for (const observer of round % 2 ? ['on', 'off'] : ['off', 'on']) {
    const directory = join(output, [program, phase, round, observer].join('-'));
    try {
      const response = await execute(process.execPath, [worker, '--package', packageRoot, '--program', program, '--phase', phase, '--observer', observer, '--out', directory], { cwd: stage, timeout: 30000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH } });
      await writeFile(join(directory, 'worker.stderr'), response.stderr);
      const sample = JSON.parse(response.stdout);
      pair[observer] = sample;
      results.push({ program, phase, round, observer, status: 'PASS', ...sample });
    } catch (error) {
      await writeFile(join(output, [program, phase, round, observer, 'failure.json'].join('-')), JSON.stringify({ status: 'FAILED', code: error.code ?? null, signal: error.signal ?? null, stdout: error.stdout ?? '', stderr: error.stderr ?? '', requiresCleanupReview: true }));
      throw error;
    }
    await writeFile(join(output, 'samples.jsonl'), results.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const check = sameWork(pair.off, pair.on);
  pairs.push({ program, phase, round, ...check });
  await writeFile(join(output, 'pairs.json'), JSON.stringify(pairs, null, 2));
  assert.equal(check.status, 'MATCH', 'Observer changed work or lost evidence');
}
const groups = [];
for (const program of programs) for (const phase of ['cold', 'steady']) {
  const selected = results.filter(row => row.program === program && row.phase === phase);
  const off = selected.filter(row => row.observer === 'off'), on = selected.filter(row => row.observer === 'on');
  const deltaMs = on.map(a => a.workloadMs - off.find(b => b.round === a.round).workloadMs);
  const deltaPercent = on.map(a => 100 * (a.workloadMs / off.find(b => b.round === a.round).workloadMs - 1));
  const medianDelta = summarize(deltaPercent).median;
  groups.push({ program, phase, pairs: rounds, elapsedMs: { off: summarize(off.map(x => x.workloadMs)), on: summarize(on.map(x => x.workloadMs)) }, deltaMs: summarize(deltaMs), deltaPercent: summarize(deltaPercent), observationBudget: Math.abs(medianDelta) <= 5 ? 'WITHIN_PROPOSED_BUDGET' : 'EXCEEDS_PROPOSED_BUDGET', rawScope: 'Process CPU/RSS, native call count and collector bytes per sample. Export is outside workload time.' });
}
await writeFile(join(output, 'comparison.json'), JSON.stringify({ schema: 1, traffic: 'controlled', pairs, groups, modelRequests: 0, limitations: ['Observer percentages describe this fixed small workload only.', 'Exceeding 5 percent invalidates using measured duration as a natural baseline.', 'No inference about model quality, native client internals or workload frequency.'] }, null, 2) + '\n');
console.log(JSON.stringify({ status: 'PASS', pairs: pairs.length, groups, modelRequests: 0 }));
