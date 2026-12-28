// The exact same typed entry for all three trees. Calling this function starts services.
// Supply task assets and a scoped route explicitly. Importing the file has no effects.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deployAgensh, type AgenshDeploymentOptions } from './deploy.js';
import { windows } from '../../live/types.js';

type Inputs = Pick<
  AgenshDeploymentOptions,
  'directory' | 'image' | 'archiveSha256' | 'model' | 'effort' | 'upstream' | 'headers' | 'traffic'
> & { promptDirectory: string; templateDirectory: string };

export async function configure(input: Inputs): Promise<AgenshDeploymentOptions> {
  const { promptDirectory, templateDirectory, ...connection } = input;
  const load = (dir: string, file: string) => readFile(join(dir, file), 'utf8');
  const task = 'jgm__pandoc.5caad90';
  const brief = (await load(templateDirectory, 'task_brief.txt')).replaceAll('${TASK}', task);
  return {
    ...connection,
    task,
    brief,
    seed: 'task-documents',
    durationMs: input.traffic === 'model' ? windows.A * 60_000 : 3_600_000,
    clockSpeed: 1,
    staggerMs: 30_000,
    tickMs: 1_000,
    prompts: {
      role: await load(promptDirectory, 'prompts/agents.md'),
      briefs: await load(promptDirectory, 'briefs.md'),
      benchmark: await load(templateDirectory, 'benchmark_brief.txt'),
      kickoff: await load(promptDirectory, 'prompts/kickoff.txt'),
      channelName: 'pbench-task',
    },
  };
}

export async function run(input: Inputs) {
  const result = await deployAgensh(await configure(input));
  if (result.run.errors.length || !result.resources.servicesRemoved || result.resources.forced.length)
    throw Error('Incomplete run or cleanup. Inspect the private deployment report.');
  return result;
}
