import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { controlledResponses, prompts, replies } from '../candidate/loopback.js';
import { actions } from '../candidate/legion-native.js';
import { deployLegion } from './legion.js';
import type { Options } from './types.js';

/** Use the same actions as the native engineering probe but real isolated workers,
 * actual SDK route and Docker workspaces. No external inference or credentials. */
const [directory, image, archiveSha256, templateDirectory, task] = process.argv.slice(2);
if (!task) throw Error('Expected DIRECTORY IMAGE ARCHIVE_SHA256 TEMPLATE_DIR TASK_DIR');
await mkdir(directory, { mode: 0o700 });
const fixture = JSON.parse(await readFile('benchmarks/fidelity/cases/L.json', 'utf8'))
  .find((v: { id: string }) => v.id === 'L18')
  .vectors.find((v: { name: string }) => v.name === 'nativeWorkers').input;
const stages = new Map<string, number>();
const endpoint = await controlledResponses(
  (body) => {
    const { name, phase, reason } = JSON.parse(prompts(body).at(-1)!);
    const key = [name, phase, reason].join('/');
    const n = stages.get(key) ?? 0;
    stages.set(key, n + 1);
    const command =
      phase === 'final'
        ? fixture.actions.final
        : reason === 'start'
          ? fixture.actions.initial[name]
          : fixture.actions.continuation[name];
    const plan = actions(
      command.replace(
        'cp calc.py executable',
        'if test -e executable; then unlink executable; fi\ncp calc.py executable',
      ),
    );
    const decision = plan[n];
    // Exercise the explicit no-parent representation through the deployed Pi client.
    if (decision && typeof decision !== 'string' && decision.name === 'message_board_post') {
      return { ...decision, args: { channel: 'general', reply_to: null, ...(decision.args as object) } };
    }
    if (!decision && phase === 'final' && replies(body).at(-1)?.text !== '12\n')
      throw Error('Unexpected final build');
    return decision ?? 'done';
  },
  64,
  false,
);
try {
  const options: Options = {
    directory,
    image,
    archiveSha256,
    templateDirectory,
    id: 'L',
    traffic: 'controlled',
    upstream: endpoint.baseUrl + '/responses',
    headers: {},
    provider: 'loopback',
    model: 'gpt-6.1-sol',
    effort: 'medium',
    backend: 'pi',
    durationMs: 75_000,
    instructions: await readFile(join(task, 'instruction.md'), 'utf8'),
  };
  const result = await deployLegion(options);
  await writeFile(join(directory, 'result.json'), JSON.stringify(result));
  const summary = {
    status: result.status.state,
    finals: result.status.final_done,
    wakes: result.status.wakes_total,
    active: result.members.length,
    archiveSha256,
    transport: result.requests.length,
    removed: result.workspace.absent.length,
    errors: endpoint.trace.errors,
    verified: result.verification,
  };
  console.log(JSON.stringify(summary));
  if (
    summary.status !== 'done' ||
    summary.finals !== 4 ||
    summary.wakes !== 1 ||
    summary.removed !== 4 ||
    summary.verified !== 'consistent' ||
    summary.errors.length
  )
    process.exitCode = 1;
} finally {
  await endpoint.close();
  await writeFile(join(directory, 'rehearsal.json'), JSON.stringify(endpoint.trace));
}
