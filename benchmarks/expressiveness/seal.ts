import { readFile, mkdir, rm } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { digestFile, deployment, save, type Registration } from './registry.js';
import { runSample, type Deployment, type Sample } from './runner.js';
import { expect } from './checks/types.js';

export type TrialEntry = Registration['trials'][number];
const originals = ['sample.json', 'run.json', 'trace.jsonl'] as const;

/** Exclusive admission, one new work directory per registered case. Never retry or pick a replacement sample. */
export async function record(root: string, trial: TrialEntry, registration: Registration, config: Deployment) {
  const { experiment, plan } = trial;
  const route = await deployment(plan.id, config, registration.install.archive);
  expect(isDeepStrictEqual(route, trial.route), 'Deployment differs from preregistration');
  const directory = join(root, plan.id);
  const lock = join(root, '.active');
  await mkdir(lock, { mode: 0o700 });
  try {
    await mkdir(directory, { mode: 0o700 });
    const began = Date.now();
    await save(join(directory, 'admission.json'), { experiment, began, plan });
    const sample = await runSample(plan.id, config, directory, registration.install.archive);
    const finished = Date.now();
    await save(join(directory, 'sample.json'), sample);
    const hashes = Object.fromEntries(await Promise.all(originals.map(async name =>
      [name, await digestFile(join(directory, name))])));
    const path = join(directory, 'seal.json');
    await save(path, { experiment, began, finished, hashes });
    return { experiment, id: plan.id, requests: sample.requests.length, seal: await digestFile(path) };
  } finally { await rm(lock, { recursive: true }); }
}

export async function loadSample(directory: string, entry: TrialEntry, pin?: string) {
  const file = join(directory, 'seal.json');
  const seal = await digestFile(file);
  expect(!pin || seal === pin, 'Evidence differs from the externally recorded seal');
  const { experiment, hashes, began, finished } = JSON.parse(await readFile(file, 'utf8'));
  expect(experiment === entry.experiment, 'Another experiment was substituted');
  for (const name of originals)
    expect(hashes[name] === await digestFile(join(directory, name)), 'Saved original changed ' + name);
  const sample: Sample = JSON.parse(await readFile(join(directory, 'sample.json'), 'utf8'));
  const { plan, run, workspace, provider } = sample;
  expect(isDeepStrictEqual(plan, entry.plan) && provider === entry.route.provider &&
    run.model === entry.route.model && run.effort === entry.route.effort &&
    run.startedAt >= began && run.endedAt <= finished, 'Settings or timestamps differ from registration');
  expect(isDeepStrictEqual(run, JSON.parse(await readFile(join(directory, 'run.json'), 'utf8'))), 'Run export changed');
  const trace = (await readFile(join(directory, 'trace.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  expect(isDeepStrictEqual(trace.filter(t => t.kind === 'request').map(t => t.receipt), sample.requests) &&
    isDeepStrictEqual(trace.filter(t => t.kind === 'snapshot').map(t => t.delivery), sample.checkpoints) &&
    isDeepStrictEqual(trace.filter(t => t.kind === undefined), run.events) &&
    isDeepStrictEqual(trace.at(-1), { kind: 'workspace', proof: workspace }), 'Trace diverges from saved evidence');
  if (sample.git) {
    const log = await readFile(join(directory, 'git', 'events.ndjson'), 'utf8');
    expect(isDeepStrictEqual(log.trimEnd().split('\n').map(line => JSON.parse(line)), sample.git.events),
      'Git transaction journal changed');
  }
  return { sample, seal, began, finished };
}
