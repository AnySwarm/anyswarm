import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { teamRepository, type GitEvent } from '../../../expressiveness/git/server.js';
import { git, command } from '../../../../examples/swarm-program/expressiveness/reference/compiler/repository.js';
import { memberHarness } from './host.js';
import type { GitPacket } from '../G.js';

/** Local hardening is explicitly separate from the public file-lock protocol:
 * positive writer stop, revoked Git authority, owner check and compare-and-swap
 * against a re-read head are all required before administrative lock recovery. */
export async function recoveryProbe(packet: GitPacket): Promise<any> {
  const events: GitEvent[] = [],
    decisions: { when: string; decision: string }[] = [];
  const service = await teamRepository({
    directory: join(packet.work, 'hardened'),
    listen: '127.0.0.1',
    mode: 'locks',
    protectedPaths: [],
    seed: { 'README.md': 'Hardened recovery drill.\n' },
    observe: (event) => events.push(event),
  });
  const [holder, survivor] = packet.input.members;
  const actors = [holder, survivor];
  const members = await memberHarness(actors);
  const clones = new Map<string, string>();
  let writer: ReturnType<typeof spawn> | undefined,
    writerStopped = false,
    revoked = false;
  try {
    for (const actor of actors) {
      const cwd = join(packet.work, 'clones', actor);
      await mkdir(join(packet.work, 'clones'), { recursive: true });
      const authorization =
        'Authorization: Basic ' + Buffer.from(actor + ':' + service.authorize(actor)).toString('base64');
      const result = await command(packet.work, 'git', [
        '-c',
        'http.extraHeader=' + authorization,
        'clone',
        service.url,
        cwd,
      ]);
      if (result.exit) throw Error('Recovery clone failed');
      await git(cwd, 'config', 'http.extraHeader', authorization);
      await git(cwd, 'config', 'user.name', actor);
      await git(cwd, 'config', 'user.email', actor + '@example.invalid');
      clones.set(actor, cwd);
    }
    const first = clones.get(holder)!,
      second = clones.get(survivor)!;
    await members.perform(holder, async () => {
      await mkdir(join(first, 'current_tasks'));
      await writeFile(join(first, 'current_tasks', 'recover'), holder + '\n');
      await git(first, 'add', '.');
      await git(first, 'commit', '-m', 'Claim recovery task');
      await git(first, 'push', 'origin', 'HEAD:main');
    });
    // Prepare an actual unpublished effect owned by the old credential. The
    // process remains alive until the supervisor positively observes its exit.
    await writeFile(join(first, 'late.txt'), 'late old-generation write\n');
    await git(first, 'add', 'late.txt');
    await git(first, 'commit', '-m', 'Old writer late proposal');
    writer = spawn(process.execPath, ['-e', "process.stdout.write('writer-ready\\n');setInterval(()=>{},1000)"], {
      cwd: first,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH },
    });
    await once(writer.stdout!, 'data');
    const recover = async (expectedHead: string, expectedOwner: string) => {
      if (!writerStopped) return 'defer_live_writer';
      if (!revoked) return 'defer_authorized_writer';
      const head = await service.head();
      if (head !== expectedHead) return 'retry_changed_head';
      const current = await command(packet.work, 'git', [
        '--git-dir',
        join(packet.work, 'hardened', 'team.git'),
        'show',
        head + ':current_tasks/recover',
      ]);
      if (current.exit || current.stdout !== expectedOwner + '\n') return 'owner_changed';
      await service.recoverLock('recover', expectedOwner);
      return 'released';
    };
    const initial = await service.head();
    decisions.push({
      when: 'writer_running',
      decision: (await recover(initial, holder)) === 'defer_live_writer' ? 'WRITER_RUNNING' : 'UNEXPECTED',
    });
    const exited = once(writer, 'close');
    writer.kill('SIGTERM');
    await exited;
    writerStopped = writer.exitCode !== null || writer.signalCode !== null;
    service.revoke(holder);
    revoked = true;
    await members.perform(survivor, async () => {
      await git(second, 'fetch', 'origin');
      await git(second, 'reset', '--hard', 'origin/main');
      await writeFile(join(second, 'survivor.txt'), packet.input.survivorValue);
      await git(second, 'add', '.');
      await git(second, 'commit', '-m', 'Preserve surviving work');
      await git(second, 'push', 'origin', 'HEAD:main');
    });
    decisions.push({
      when: 'changed_branch',
      decision: (await recover(initial, holder)) === 'retry_changed_head' ? 'STALE_HEAD' : 'UNEXPECTED',
    });
    const latest = await service.head();
    const finalRecovery = await recover(latest, holder);
    if (finalRecovery !== 'released') throw Error('Conditional recovery did not release the abandoned lock');
    const httpLate = await members.perform(holder, () => command(first, 'git', ['push', 'origin', 'HEAD:main']));
    // Fault injection bypasses only HTTP advertisement, delivering a real forced
    // receive-pack request under the revoked identity. The production Git hook
    // must reject it before any ref effect, even though the client sends a pack.
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    const receiver = join(packet.work, 'revoked-receive.sh');
    await writeFile(
      receiver,
      '#!/bin/sh\nexport ANYSWARM_GIT_STATE=' +
        quote(join(packet.work, 'hardened', 'policy.json')) +
        '\nexport ANYSWARM_GIT_ACTOR=' +
        quote(holder) +
        '\nexec git-receive-pack "$@"\n',
    );
    await chmod(receiver, 0o700);
    const late = await members.perform(holder, () =>
      command(first, 'git', [
        'push',
        '--force',
        '--receive-pack=' + receiver,
        join(packet.work, 'hardened', 'team.git'),
        'HEAD:main',
      ]),
    );
    const evaluator = join(packet.work, 'verify');
    await git(packet.work, 'clone', join(packet.work, 'hardened', 'team.git'), evaluator);
    const locks = await command(evaluator, 'git', ['ls-tree', '--name-only', 'HEAD:current_tasks']);
    const lateFile = await command(evaluator, 'git', ['cat-file', '-e', 'HEAD:late.txt']);
    const closed = await members.close();
    return {
      events: [
        { key: 'recovery', value: decisions },
        {
          key: 'lateWrite',
          value: {
            exit: late.exit,
            remoteDenied: (await readFile(join(packet.work, 'hardened', 'hooks.ndjson'), 'utf8'))
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line))
              .some((hook) => hook.actor === holder && hook.reason === 'REVOKED'),
          },
        },
        {
          key: 'remaining',
          value: {
            locks: locks.stdout.trim().split('\n').filter(Boolean),
            survivor: await readFile(join(evaluator, 'survivor.txt'), 'utf8'),
            lateVisible: lateFile.exit === 0,
            writerStopped,
          },
        },
      ],
      records: [closed.record],
      raw: {
        mode: 'local-hardening',
        git: events,
        finalRecovery,
        httpLate: { exit: httpLate.exit, stderr: httpLate.stderr },
        receivePackHooks: await readFile(join(packet.work, 'hardened', 'hooks.ndjson'), 'utf8'),
        lateClient: {
          exit: late.exit,
          stderr: late.stderr.replace(/Authorization:[^\r\n]*/g, 'Authorization: <redacted>'),
        },
        writer: { exit: writer.exitCode, signal: writer.signalCode },
        report: closed.report,
      },
    };
  } finally {
    if (writer && writer.exitCode === null && writer.signalCode === null) {
      const ended = once(writer, 'close');
      writer.kill('SIGKILL');
      await ended;
    }
    await members.close();
    await service.close();
  }
}
