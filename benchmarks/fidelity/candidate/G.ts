import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CompilerRepository,
  git,
  command,
} from '../../../examples/swarm-program/expressiveness/reference/compiler/repository.js';
import { memberHarness } from './compiler/host.js';

type Input = { members: string[]; scenario: string; [key: string]: any };
export interface GitPacket {
  id: string;
  vector: string;
  input: Input;
  work: string;
  seed: string;
  variant: string;
}
export async function run(packet: GitPacket): Promise<any> {
  if (packet.input.scenario === 'generation')
    return (await import('./compiler/generations.js')).generationProbe(packet);
  if (packet.input.scenario === 'recovery') return (await import('./compiler/recovery.js')).recoveryProbe(packet);
  const { input, work, seed } = packet;
  const repo = await CompilerRepository.create(
    join(work, 'repository'),
    input.members,
    input.scenario === 'private'
      ? {
          'README.md': 'Shared compiler project.\n',
          'current_tasks/.gitkeep': '',
          'shared.txt': 'Published baseline.\n',
        }
      : undefined,
  );
  const members = await memberHarness(input.members);
  const events: { key: string; value: unknown }[] = [];
  const emit = (key: string, value: unknown) => events.push({ key, value });
  const perform = <T>(actor: string, task: () => Promise<T>) => members.perform(actor, task);
  try {
    if (input.scenario === 'private') {
      await perform(input.members[0], () =>
        repo.write(input.members[0], input.privatePath, input.privateValue.replaceAll('__SEED__', seed)),
      );
      emit('workspaces', {
        members: input.members,
        distinct: new Set(input.members.map((actor) => repo.cwd(actor))).size,
        remoteCount: new Set(
          await Promise.all(input.members.map((actor) => git(repo.cwd(actor), 'remote', 'get-url', 'origin'))),
        ).size,
      });
      emit(
        'private',
        Object.fromEntries(
          await Promise.all(
            input.members.map(async (actor) => [
              actor,
              (await perform(actor, () => repo.read(actor, input.privatePath))) !== undefined,
            ]),
          ),
        ),
      );
      emit('publishedPaths', await repo.paths());
    } else if (input.scenario === 'race') {
      const first = input.tasks[0];
      for (const actor of input.members)
        await perform(actor, async () => {
          await repo.write(actor, 'current_tasks/' + first, actor + '\n');
          await repo.commit(actor, 'Claim ' + first);
        });
      const barrier = await repo.receiveBarrier(input.members.length);
      const firstAttempts = (await Promise.all(
        input.attemptOrder.map((actor: string) =>
          perform(actor, async () => ({ actor, result: await repo.push(actor) })),
        ),
      )) as { actor: string; result: { exit: number; stderr: string } }[];
      const arrivals = await barrier.arrivals();
      await barrier.close();
      emit('competition', {
        attempts: firstAttempts.length,
        receivePackArrivals: arrivals.length,
        accepted: firstAttempts.filter((result) => result.result.exit === 0).length,
        remoteRejected: firstAttempts.filter(
          (result) =>
            result.result.exit !== 0 &&
            /remote:|remote rejected|failed to update ref|cannot lock ref/.test(result.result.stderr),
        ).length,
      });
      const reselection: { prior: string; then: string[] }[] = [];
      for (const { actor, result } of firstAttempts)
        if (result.exit) {
          await perform(actor, async () => {
            await repo.resetClaim(actor);
            const held = await repo.locks();
            const selected = input.tasks.find((task: string) => !held.includes(task));
            if (!selected) throw Error('No unclaimed task after refresh');
            const retried = await repo.claim(actor, selected, actor + '\n');
            if (retried.exit) throw Error('Reselected push failed');
            reselection.push({ prior: 'remote_rejected', then: ['fetch', 'read_locks', 'new_lock_published'] });
          });
        }
      emit('reselection', reselection);
      emit('claims', await repo.locks());
    } else if (input.scenario === 'filenames') {
      const accepted = [];
      for (let i = 0; i < input.locks.length; i++) {
        const actor = input.members[i % input.members.length],
          lock = input.locks[i];
        await perform(actor, () => repo.resetClaim(actor));
        const result = await perform(actor, () => repo.claim(actor, lock.path, lock.description));
        accepted.push({ file: lock.path, exit: result.exit });
      }
      emit('accepted', accepted);
      emit(
        'locks',
        Object.fromEntries(
          await Promise.all(
            (await repo.locks()).map(async (path) => [
              path,
              await readFile(join(await repo.clone(join(work, 'locks-' + path)), 'current_tasks', path), 'utf8'),
            ]),
          ),
        ),
      );
    } else if (input.scenario === 'integration') {
      const [first, second, unfinished] = input.members;
      await perform(first, () => repo.claim(first, 'first.txt', first + '\n'));
      await perform(second, () => repo.resetClaim(second));
      await perform(second, () => repo.claim(second, 'second.txt', second + '\n'));
      await perform(unfinished, () => repo.resetClaim(unfinished));
      await perform(unfinished, () => repo.claim(unfinished, unfinished + '.txt', unfinished + '\n'));
      for (const actor of [first, second]) await perform(actor, () => repo.resetClaim(actor));
      const firstPath = input.conflict ? 'shared.txt' : 'a.txt',
        secondPath = input.conflict ? 'shared.txt' : 'b.txt';
      if (input.conflict) {
        await perform(first, async () => {
          await repo.write(first, 'shared.txt', 'baseline\n');
          await repo.commit(first, 'Shared baseline');
          await repo.push(first);
        });
        await perform(second, () => repo.resetClaim(second));
      }
      await perform(first, async () => {
        await repo.write(first, firstPath, input.firstValue);
        await repo.commit(first, 'First contribution');
      });
      const firstCommit = await git(repo.cwd(first), 'rev-parse', 'HEAD');
      await perform(second, async () => {
        await repo.write(second, secondPath, input.secondValue);
        await rm(join(repo.cwd(second), 'current_tasks', 'second.txt'));
        await repo.commit(second, 'Peer contribution');
        if ((await repo.push(second)).exit) throw Error('Peer publication failed');
      });
      const peerCommit = await git(repo.cwd(second), 'rev-parse', 'HEAD');
      const merge = await perform(first, () => repo.sync(first));
      const conflicts = (await git(repo.cwd(first), 'diff', '--name-only', '--diff-filter=U'))
        .split('\n')
        .filter(Boolean);
      if (merge.exit) {
        if (!conflicts.length) throw Error('Merge failed without explicit conflict');
        await perform(first, async () => {
          await repo.write(first, 'shared.txt', input.firstValue + input.secondValue);
          await repo.commit(first, 'Resolve both contributions');
        });
      }
      const parents =
        (await git(repo.cwd(first), 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ').length - 1;
      const retained = await Promise.all(
        [firstCommit, peerCommit].map(
          async (commit) =>
            (await command(repo.cwd(first), 'git', ['merge-base', '--is-ancestor', commit, 'HEAD'])).exit,
        ),
      );
      await perform(first, async () => {
        await rm(join(repo.cwd(first), 'current_tasks', 'first.txt'));
        await repo.commit(first, 'Release completed task');
        if ((await repo.push(first)).exit) throw Error('Integrated publication failed');
      });
      const evaluator = await repo.clone(join(work, 'independent-integration'));
      emit('merge', { initialExit: merge.exit, conflicts, parents, contributionsRetained: retained });
      const files: Record<string, string> = {};
      for (const path of new Set([firstPath, secondPath]))
        files[path] = await readFile(join(evaluator, path), 'utf8');
      emit('files', files);
      emit('remainingLocks', await repo.locks());
    } else if (input.scenario === 'delivery') {
      for (let i = 0; i < input.modules.length; i++) {
        const actor = input.members[i % input.members.length],
          module = input.modules[i];
        await perform(actor, () => repo.resetClaim(actor));
        await perform(actor, () => repo.claim(actor, module.name + '.txt', actor + '\n'));
        await perform(actor, async () => {
          for (const [path, content] of Object.entries(module.files))
            await repo.write(actor, path, content as string);
          await rm(join(repo.cwd(actor), 'current_tasks', module.name + '.txt'));
          await repo.commit(actor, 'Implement ' + module.name);
          if ((await repo.push(actor)).exit) throw Error('Delivery push rejected');
        });
      }
      const evaluator = await repo.clone(join(work, 'independent-build'));
      const checker = join(work, 'checker.mjs');
      await writeFile(checker, input.checker);
      const evaluate = async () => {
        const result = await command(work, process.execPath, [checker, evaluator]);
        if (result.exit) throw Error('Independent checker failed: ' + result.stderr);
        return JSON.parse(result.stdout);
      };
      emit('checks', await evaluate());
      const target = join(evaluator, input.ablate.path),
        before = await readFile(target, 'utf8');
      if (!before.includes(input.ablate.before)) throw Error('Ablation target absent');
      await writeFile(target, before.replace(input.ablate.before, input.ablate.after));
      emit('ablation', await evaluate());
      emit('remainingLocks', await repo.locks());
    } else throw Error('Unknown Git scenario');
    const closed = await members.close();
    return {
      events,
      records: [closed.record],
      raw: { git: repo.trace, head: await repo.head(), report: closed.report },
    };
  } finally {
    await members.close();
    await rm(join(work, 'repository'), { recursive: true, force: true });
  }
}
