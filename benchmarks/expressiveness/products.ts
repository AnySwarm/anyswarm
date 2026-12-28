import { spawn, execFile } from 'node:child_process';
import { open, readFile, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { projectFor } from './campaign.js';
import { deliveries } from './checks/continuous.js';
import { expect } from './checks/types.js';
import type { Sample } from './runner.js';
import { digestFile } from './registry.js';

export interface Evaluation {
  upstream: string;
  python: string;
  harnessImages?: string;
}
type Assessment = {
  consistent: boolean;
  businessPassed: boolean;
  built: boolean;
  official: { verified: boolean; passed: number; total: number } | null;
  originalSha256: string;
};
const checker = join(import.meta.dirname, 'evaluation', 'run.py');
const exec = promisify(execFile);

/** Run each designated delivery separately. Never substitute an earlier, better building revision. */
export async function evaluate(sample: Sample, directory: string, config: Evaluation) {
  const task = projectFor(sample.plan.id);
  expect(task, 'A ProgramBench case is required');
  const root = join(directory, 'evaluations');
  await mkdir(root, { mode: 0o700 });
  const finished = [];
  for (const { key, source } of await deliveries(sample, directory)) {
    const log = await open(join(root, key + '.log'), 'wx', 0o600);
    try {
      const output = join(root, key);
      const child = spawn(config.python, ['-B', checker, 'evaluate', '--upstream', config.upstream,
        '--source', source, '--task', task, '--output', output,
        ...(config.harnessImages ? ['--harness-images', config.harnessImages] : [])],
      { stdio: ['ignore', log.fd, log.fd] });
      const exit = await new Promise<number | null>((resolve, reject) => {
        child.once('close', resolve);
        child.once('error', reject);
      });
      const original = await digestFile(join(output, 'receipt-integrity.json')).catch(() => undefined);
      finished.push({ key, exit, original });
    } finally { await log.close(); }
  }
  return finished;
}

export async function recheck(sample: Sample, directory: string, config: Evaluation) {
  const task = projectFor(sample.plan.id);
  expect(task, 'A ProgramBench case is required');
  const assessed = [];
  for (const { key, source, agent } of await deliveries(sample, directory)) {
    const output = join(directory, 'evaluations', key);
    const { stdout } = await exec(config.python, ['-B', checker, 'recheck', '--upstream', config.upstream,
      '--source', source, '--task', task, '--output', output], { timeout: 180000 });
    const row: Assessment = JSON.parse(stdout);
    expect(row.consistent && row.official && row.originalSha256 === await digestFile(join(output, 'receipt-integrity.json')),
      'No verifiable official evaluation for ' + key);
    const detail = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    expect(detail.resourcesReleased, 'Evaluation left resources unresolved');
    const business = detail.business.filter((b: { passed: boolean }) => b.passed).length;
    assessed.push({ key, agent, original: row.originalSha256, built: row.built, business,
      businessPassed: row.businessPassed, official: row.official });
  }
  return assessed;
}
