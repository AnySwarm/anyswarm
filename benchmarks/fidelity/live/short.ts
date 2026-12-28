import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { exchangeTrial } from '../../../examples/swarm-program/expressiveness/live/board.js';
import { compilerTrial } from '../../../examples/swarm-program/expressiveness/reference/compiler/program.js';
import { compilerReferenceSeed } from '../../../examples/swarm-program/expressiveness/reference/compiler/task.js';
import { scaleMASTrial } from '../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';
import { researchLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/research/live.js';
import { teamsLiveTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/live.js';
import { provision, commandLines } from '../../expressiveness/provision.js';
import { trialRoute, sha256, type RequestReceipt } from '../../expressiveness/route.js';
import { withCompletion } from '../../expressiveness/sample.js';
import { runTrial } from '../../expressiveness/driver.js';
import { teamRepository, type GitEvent } from '../../expressiveness/git/server.js';
import { cloneCommand } from '../../expressiveness/git/team.js';
import { restrictTcp } from '../../expressiveness/network.js';
import { log, type Options } from './types.js';

export const question =
  'When did the hill observatory first open, why do two published dates disagree, and what distinguishes those events? Cite the primary evidence and state what remains uncertain.';
export const documents = {
  'archive.txt': [
    'The construction board certified the dome in 1996.',
    'The hill observatory first opened to visitors on 12 May 1998.',
  ],
  'directory.txt': [
    'The 2005 city directory lists 2001 as the opening year of the hill observatory.',
    'The directory was prepared from a city press release.',
  ],
  'register.txt': [
    'The signed register records first admission on 12 May 1998.',
    'The observatory reopened in 2001 after repairs. The later ceremony was a reopening.',
  ],
};
export function teamMaterial(seed: string) {
  return ['run_state', 'leases', 'log'].map((field) => ({
    field,
    expected: sha256(seed + '/report/' + field).slice(0, 16),
  }));
}
export function scenario(id: Options['id'], seed: string, remote: string, directory?: string) {
  switch (id) {
    case 'B':
      return withCompletion(
        exchangeTrial(
          'board',
          Array.from({ length: 4 }, (_, i) => sha256(seed + '/' + i).slice(0, 16)),
        ),
      );
    case 'G':
      return compilerTrial({ remote, names: ['red', 'green', 'blue'], generations: 2 });
    case 'R':
      return researchLiveTrial({
        question,
        documents,
        views: [
          { view: 'Contemporaneous evidence', source: 'archive.txt' },
          { view: 'Retrospective evidence', source: 'directory.txt' },
        ],
        authority: 'register.txt',
      });
    case 'S':
      return scaleMASTrial({
        members: ['red', 'blue', 'green', 'gold'],
        resources: Object.entries(documents).map(([address, lines]) => ({
          address: 'resource:' + address,
          text: lines.join('\n'),
        })),
        prompt:
          question +
          ' Resources available: resource:archive.txt, resource:directory.txt, resource:register.txt. ' +
          'Choose a first source independently. Publish the finding, search for other work, visit returned addresses, then verify and cite complementary evidence in a final publication and your final JSON. Separate named uses in your rationale with semicolons. End with a non-empty answer.',
      });
    case 'T':
      return teamsLiveTrial({ material: teamMaterial(seed), directory });
    default:
      throw Error('Unknown short workload');
  }
}

export async function runShort(options: Options, seed: string) {
  const { id, model, effort, backend, directory, image, durationMs } = options;
  const deployment = await provision('docker', directory, { image });
  let repository: Awaited<ReturnType<typeof teamRepository>> | undefined;
  let route: Awaited<ReturnType<typeof trialRoute>> | undefined;
  const history: GitEvent[] = [],
    requests: RequestReceipt[] = [];
  try {
    if (deployment.proof.candidateDigest !== options.archiveSha256)
      throw Error('Worker differs from installed package');
    if (id === 'G') {
      const files = compilerReferenceSeed();
      repository = await teamRepository({
        listen: deployment.listen,
        directory: join(directory, 'git'),
        seed: files,
        protectedPaths: Object.keys(files),
        mode: 'shared',
        observe: (e) => history.push(e),
      });
    }
    route = await trialRoute({
      ...options,
      listen: deployment.listen,
      observe: (r) => {
        requests.push(r);
        log(directory, 'provider', r);
      },
    });
    route.signal.addEventListener('abort', () => repository?.seal(), { once: true });
    const port = Number(new URL(route.baseUrl).port);
    const env = deployment.connect(port);
    if (id === 'T')
      await writeFile(join(directory, 'contract.json'), JSON.stringify(teamMaterial(seed)), {
        mode: 0o600,
        flag: 'wx',
      });
    const trial = scenario(id, seed, 'origin', join(directory, 'team'));
    const ports = repository ? [port, Number(new URL(repository.url).port)] : [port];
    const run = await runTrial(trial, {
      environment: env,
      backend,
      model,
      effort,
      durationMs,
      route,
      command: restrictTcp(deployment.command, ports),
      captureCommands: id === 'T' || id === 'G',
      async prepare({ lease, agent, signal }) {
        if (!repository) return;
        const clone = cloneCommand(repository.url, agent.id, repository.authorize(agent.id));
        const lines = await commandLines(env, lease, clone, signal);
        log(directory, 'clones', { agent: agent.id, at: Date.now(), head: lines.at(-1) });
      },
      async stopped(agent) {
        repository?.revoke(agent.id);
      },
      trace: (e) => log(directory, 'native', e),
    });
    await writeFile(join(directory, 'run.json'), JSON.stringify(run), { mode: 0o600, flag: 'wx' });
    const head = await repository?.head();
    await repository?.exportTree(join(directory, 'tree'), head);
    const state = 'workspace' in trial ? trial.workspace : 'store' in trial ? trial.store : undefined;
    return { run, requests, workspace: deployment.proof, history, head, state };
  } finally {
    route?.seal();
    try {
      await repository?.close();
    } finally {
      try {
        await route?.close();
      } finally {
        await deployment.close();
      }
    }
  }
}
