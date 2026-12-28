/** One already registered launch, installed in a new external project.
 * Planning and all engineering commands are independent of this executable. */
import { mkdir, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { stage } from '../benchmarks/fidelity/stage.ts';
import { fileDigest, identity, load, requireValue, root, save } from '../benchmarks/fidelity/model.ts';
import { readLock } from '../benchmarks/fidelity/registry.ts';
import { checkSource, interpreter } from '../benchmarks/fidelity/provision.ts';
import { windows, type Arm, type Options } from '../benchmarks/fidelity/live/types.ts';

const str = { type: 'string' } as const;
const { values: v } = parseArgs({
  options: {
    arm: str,
    archive: str,
    image: str,
    task: str,
    templates: str,
    provider: str,
    model: str,
    effort: str,
    'exp-id': str,
    registration: str,
    profile: str,
    plan: str,
    'plan-sha256': str,
    backend: str,
    run: { type: 'boolean' },
  },
});
const id = v.arm as Arm;
requireValue(
  Object.hasOwn(windows, id) && v.archive && v.plan && v.model && v.effort && v.provider && v['exp-id'],
  'Supply arm, archive, plan, model, effort, provider and EXP ID',
);
requireValue(/^EXP-\d{8}-\d{2,}$/.test(v['exp-id']), 'Missing registration ID');
const isSource = id.startsWith('source-'),
  group = id.slice(-1);
const backend = (v.backend ?? (group === 'L' ? 'pi' : 'codex')) as Options['backend'];
requireValue(['pi', 'codex', 'dsh', 'freehand'].includes(backend), 'Unsupported native client');
if (group === 'L' || group === 'A') {
  requireValue(backend === (group === 'L' ? 'pi' : 'codex'), 'This paired profile requires matching clients');
  const problem = await checkSource(group, await readLock());
  if (problem) throw Error(problem);
}
const archive = resolve(v.archive);
const directory = join(root, 'experiments/fidelity', v['exp-id']);
const image = v.image;
requireValue(image || id === 'source-A', 'Missing deployment image');
const metadata = image
  ? JSON.parse(execFileSync('docker', ['image', 'inspect', image], { encoding: 'utf8' }))[0]
  : undefined;
const archiveSha256 = await fileDigest(archive);
if (!isSource)
  requireValue(
    archiveSha256 === metadata.Config.Labels['org.anyswarm.archive.sha256'],
    'Unexpected Worker archive',
  );
const lock = await readLock();
const sourcePath = group === 'L' ? process.env.LEGION_REF : group === 'A' ? process.env.AGENSH_REF : undefined;
const task = v.task && resolve(v.task);
const promptDirectory = v.templates && resolve(v.templates);
const templateDirectory =
  sourcePath && join(sourcePath, group === 'A' ? 'tasks/programbench/prompts' : 'experiments/programbench');
const prompts: Record<string, string> = {};
if (group === 'L') {
  requireValue(task, 'Missing locked Legion task data');
  for (const [path, hash] of Object.entries(lock.pastel.files))
    requireValue((await fileDigest(join(task, path))) === hash, 'Pastel task mismatch');
  prompts.instruction = lock.pastel.files['instruction.md'];
  for (const name of ['team.md', 'team.yaml']) prompts[name] = await fileDigest(join(templateDirectory!, name));
}
if (group === 'A') {
  requireValue(promptDirectory, 'Supply the pinned skill export');
  for (const name of ['prompts/agents.md', 'prompts/kickoff.txt', 'briefs.md'])
    prompts[name] = await fileDigest(join(promptDirectory, name));
  for (const name of ['benchmark_brief.txt', 'task_brief.txt'])
    prompts[name] = await fileDigest(join(templateDirectory!, name));
}
const source = isSource
  ? {
      interpreter: interpreter(group),
      checkout: sourcePath!,
      task,
      launcher: join(root, 'benchmarks/fidelity/reference', group === 'L' ? 'legion' : 'agensh', 'live/launch.py'),
    }
  : undefined;
const prepared = await stage(archive);
try {
  requireValue(prepared.install.clean, 'A live candidate must be clean and built at the reviewed revision');
  const module = async (name: string) =>
    import(pathToFileURL(join(prepared.base, 'benchmarks/fidelity/live', name + '.js')).href);
  const profile = {
    provider: v.provider,
    model: v.model,
    effort: v.effort,
    backend,
    environment: 'docker',
    image: metadata?.Id ?? null,
    minutes: windows[id],
    maxMembers: id === 'G' ? 3 : 4,
  };
  // Use a non-secret seed for registration only. Private fragments are re-created
  // from independent random bytes at launch. Only schemas and instructions enter the plan.
  if (!sourcePath) {
    const { scenario } = await module('short');
    const trial = scenario(id, 'preview', 'origin');
    prompts.instructions = identity(Object.values(trial.roles).map((role: any) => role.instructions));
    prompts.tools = identity(Object.values(trial.roles).map((role: any) => role.tools));
    prompts.media = identity({
      managed: Object.values(trial.managed).map((m: any) => m.manifest),
      attached: Object.values(trial.attached ?? {}).map((open: any) => open().manifest),
    });
  }
  const registration = {
    schema: 1,
    id,
    experiment: v['exp-id'],
    archive: archiveSha256,
    source: prepared.install.candidate,
    upstream: lock.upstream[group]?.revision ?? null,
    profile,
    prompts,
    packageBytes: { examples: prepared.install.examples, runtime: prepared.install.runtime },
    lock: identity(lock),
    profileHash: identity(profile),
    inputsHash: identity(prompts),
  };
  if (!v.run) {
    requireValue(!v.registration && !v.profile && !v['plan-sha256'], 'Planning never needs a provider profile');
    await save(v.plan, registration);
    console.log(JSON.stringify({ ...registration, plan: await fileDigest(v.plan), requests: 0 }));
  } else {
    requireValue(
      v.profile &&
        v.registration &&
        /^https:\/\/github\.com\/AnySwarm\/anyswarm\/issues\/\d+#issuecomment-\d+$/.test(v.registration),
      'Supply the prior registration and a trusted local profile',
    );
    requireValue(
      v['plan-sha256'] === (await fileDigest(v.plan)) && identity(await load(v.plan)) === identity(registration),
      'Plan differs from deployment',
    );
    const config = (await import(pathToFileURL(resolve(v.profile)).href)).default;
    requireValue(
      config.traffic === 'model' &&
        config.provider === v.provider &&
        config.model === v.model &&
        config.effort === v.effort &&
        config.upstream &&
        config.headers,
      'Provider profile differs from the registered route',
    );
    await mkdir(directory, { mode: 0o700 });
    await save(join(directory, 'admission.json'), {
      ...registration,
      url: v.registration,
      plan: v['plan-sha256'],
    });
    const options: Options = {
      ...profile,
      traffic: 'model',
      id,
      directory,
      image: profile.image ?? '',
      durationMs: windows[id] * 60000,
      archiveSha256,
      headers: config.headers,
      upstream: config.upstream,
      promptDirectory,
      templateDirectory,
      instructions: group === 'L' ? await readFile(join(task!, 'instruction.md'), 'utf8') : undefined,
    };
    const { randomBytes } = await import('node:crypto');
    const { launch } = await module('launch');
    await launch(options, randomBytes(24).toString('hex'), source);
    const delivery = await fileDigest(join(directory, 'delivery.json'));
    await save(join(directory, 'receipt.json'), { delivery });
    console.log(JSON.stringify({ experiment: v['exp-id'], id, delivery }));
  }
} finally {
  await rm(prepared.base, { recursive: true, force: true });
}
