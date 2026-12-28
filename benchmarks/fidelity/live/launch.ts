import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { runShort } from './short.js';
import { source, type Source } from './source.js';
import { deployLegion } from './legion.js';
import { deployAgensh } from '../candidate/agensh/deploy.js';
import { windows, type Options } from './types.js';

export async function launch(options: Options, seed: string, original?: Source) {
  const { id, directory, promptDirectory, templateDirectory } = options;
  if (
    options.durationMs !== windows[id] * 60_000 ||
    options.traffic !== 'model' ||
    !options.provider ||
    !options.model ||
    !options.effort
  )
    throw Error('Missing registered live deployment');
  async function run() {
    if (id.startsWith('source-')) {
      if (!original) throw Error('Missing pinned source launcher');
      return source(options, original);
    }
    if (id === 'L') return deployLegion(options);
    if (id === 'A') {
      if (!promptDirectory || !templateDirectory) throw Error('Missing task-role templates');
      const load = (dir: string, name: string) => readFile(join(dir, name), 'utf8');
      const task = 'jgm__pandoc.5caad90';
      const brief = (await load(templateDirectory, 'task_brief.txt')).replaceAll('$' + '{TASK}', task);
      const prompts = {
        role: await load(promptDirectory, 'prompts/agents.md'),
        briefs: await load(promptDirectory, 'briefs.md'),
        benchmark: await load(templateDirectory, 'benchmark_brief.txt'),
        kickoff: await load(promptDirectory, 'prompts/kickoff.txt'),
        channelName: 'pbench-task',
      };
      return deployAgensh({ ...options, task, brief, prompts });
    }
    return runShort(options, seed);
  }
  const result = await run();
  await writeFile(join(directory, 'delivery.json'), JSON.stringify(result), { flag: 'wx', mode: 0o600 });
}
