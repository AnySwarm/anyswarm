import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { campaign, type Case } from './campaign.js';
import { expect } from './checks/types.js';
import { sha256 } from './route.js';
import { imageFor, type Deployment } from './runner.js';
import { describeTrial } from './sample.js';

const exec = promisify(execFile);
export const cases = Object.keys(campaign) as Case[];
export const json = (value: unknown) => JSON.stringify(value) + '\n';
export const save = (path: string, value: unknown) => writeFile(path, json(value), { mode: 0o600, flag: 'wx' });
export async function digestFile(path: string) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

export interface Install {
  archiveSha256: string;
  revision: string;
  files: Record<string, string>;
}

export async function installed(consumer: string) {
  const stage = await readFile(join(consumer, 'stage.json'));
  const manifest: Install = JSON.parse(stage.toString('utf8'));
  expect(/^[a-f0-9]{64}$/.test(manifest.archiveSha256) && /^[a-f0-9]{40}$/.test(manifest.revision),
    'Invalid archive identification');
  for (const name of ['node_modules/@anyswarm/core/package.json', 'examples/swarm-program/expressiveness/index.js',
    'benchmarks/expressiveness/cli.js', 'benchmarks/expressiveness/evaluation/run.py']) {
    expect(Object.hasOwn(manifest.files, name), 'Incomplete consumer inventory');
  }
  for (const [relative, digest] of Object.entries(manifest.files)) {
    const path = resolve(consumer, relative);
    expect(path.startsWith(consumer + '/') && await realpath(path) === path && (await lstat(path)).isFile() &&
      digest === await digestFile(path), 'Consumer file changed or missing');
  }
  return { archive: manifest.archiveSha256, revision: manifest.revision, inventory: sha256(stage), node: process.version };
}

/** Pin public deployment metadata only. The bearer, client state, sandbox key and route address stay private. */
export async function deployment(id: Case, config: Deployment, archive: string) {
  const { model, provider, effort, upstream, traffic } = config;
  expect(traffic === 'model' || traffic === 'controlled', 'Explicit model or controlled traffic declaration required');
  expect(model && provider && effort && upstream && new URL(upstream).pathname.endsWith('/v1/responses'),
    'A specific Responses provider, model and effort are required');
  const route = { provider, model, effort, traffic, endpoint: sha256(upstream) };
  const target = campaign[id].environment;
  if (target === 'worktree') {
    expect(config.codex, 'Local Codex binary required');
    const path = await realpath(config.codex);
    const binary = await digestFile(path);
    const host = await digestFile(join(dirname(path), 'codex-code-mode-host'));
    return { ...route, binary, host };
  }
  const tag = imageFor(id, config)!;
  const result = await exec('/usr/bin/docker', ['image', 'inspect', tag], { timeout: 30000 });
  const [{ Id: image, Config: { Labels: labels } }] = JSON.parse(result.stdout);
  expect(labels['org.anyswarm.archive.sha256'] === archive, 'Candidate image does not match the staged archive');
  expect(target !== 'opensandbox' || config.sandbox?.endpoint && config.sandbox?.gateway, 'OpenSandbox settings required');
  return { ...route, image: String(image),
    ...(target === 'opensandbox' && { service: sha256(JSON.stringify([config.sandbox!.endpoint, config.sandbox!.gateway])) }),
    ...(labels['org.anyswarm.reference.task'] && {
      task: labels['org.anyswarm.reference.task'] as string,
      reference: labels['org.anyswarm.reference.image'] as string,
    }),
  };
}

export type Registration = {
  install: Awaited<ReturnType<typeof installed>>;
  trials: {
    experiment: string;
    plan: ReturnType<typeof describeTrial>;
    route: Awaited<ReturnType<typeof deployment>>;
  }[];
};

export async function freeze(consumer: string, root: string, first: string, config: Deployment) {
  const match = /^(EXP-\d{8}-)(\d\d)$/.exec(first);
  expect(match && Number(match[2]) > 0 && Number(match[2]) + cases.length <= 100, 'Invalid first EXP identifier');
  const install = await installed(consumer);
  const trials: Registration['trials'] = [];
  for (const id of cases) {
    const experiment = match[1] + String(Number(match[2]) + trials.length).padStart(2, '0');
    const route = await deployment(id, config, install.archive);
    trials.push({ experiment, plan: describeTrial(id), route });
  }
  const registration: Registration = { install, trials };
  await mkdir(root, { mode: 0o700 });
  await save(join(root, 'registration.json'), registration);
  return { ...install, count: trials.length, pin: sha256(json(registration)) };
}

export async function registration(consumer: string, root: string, pin: string) {
  const data = await readFile(join(root, 'registration.json'));
  expect(sha256(data) === pin, 'Registration digest differs from the external pin');
  const r: Registration = JSON.parse(data.toString('utf8'));
  expect(isDeepStrictEqual(await installed(consumer), r.install), 'Another build or runtime was staged');
  expect(isDeepStrictEqual(r.trials.map(t => t.plan), cases.map(describeTrial)), 'Campaign changed');
  return r;
}
