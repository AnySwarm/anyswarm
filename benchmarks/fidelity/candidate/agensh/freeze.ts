import { join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { api } from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import { GitWorkspace } from '../../../../examples/swarm-program/expressiveness/reference/agensh/repository.js';
import { ServiceDeployment, command } from './services.js';
import type { Packet, Sample } from '../../model.js';
export async function freezeProbe(p: Packet): Promise<Sample> {
  const deployment = new ServiceDeployment(join(p.work, 'services'));
  let result: Sample | undefined;
  try {
    await deployment.start();
    const local = await GitWorkspace.clone(
      deployment.gitUrl + '/team/main.git',
      join(p.work, 'writer'),
      deployment.gitAdmin,
    );
    await local.commit('version.txt', 'deadline\n', 'Deadline version');
    await local.git('push', 'origin', 'main');
    await local.git('fetch', 'origin');
    const deadlineTree = {
      version: await readFile(join(local.directory, 'version.txt'), 'utf8'),
      unmerged: (await local.git('ls-tree','--name-only','HEAD','--','unmerged.txt')).length>0,
    };
    await local.git('checkout', '-b', 'unmerged-work');
    await local.commit('unmerged.txt', 'This feature has not landed.\n', 'Unmerged feature');
    await local.git('push', 'origin', 'unmerged-work');
    await local.git('checkout', 'main');
    const frozen = await local.freeze(join(p.work, 'frozen'));
    await local.commit('version.txt', 'late\n', 'Late version');
    await local.git('push', 'origin', 'main');
    const lateTree = { version: await readFile(join(local.directory, 'version.txt'), 'utf8'), unmerged: (await local.git('ls-tree','--name-only','HEAD','--','unmerged.txt')).length>0 };
    const exportDirectory = join(p.work, 'export');
    await mkdir(exportDirectory, { mode: 0o700 });
    await command('tar', ['-xf', frozen.archive, '-C', exportDirectory]);
    const files = (await command('tar', ['-tf', frozen.archive])).trim().split('\n');
    const exportTree = {
      version: await readFile(join(exportDirectory, 'version.txt'), 'utf8'),
      unmerged: files.includes('unmerged.txt'),
    };
    result = {
      events: [
        { key: 'deadlineTree', value: deadlineTree },
        { key: 'lateTree', value: lateTree },
        { key: 'exportTree', value: exportTree },
        { key: 'released', value: false },
      ],
      raw: {
        cutoff: p.input.deadline,
        frozen,
        deadlineHead: frozen.head,
        lateHead: await local.git('rev-parse', 'HEAD'),
        files,
      },
    };
  } finally {
    await deployment.close();
  }
  if (!result) throw Error('No frozen artifact');
  result.events.at(-1)!.value = deployment.closed;
  return result;
}
