import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  IdentityDirectory,
  api,
  HttpFailure,
  type Identity,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import { RunClock } from '../../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { ContextBoard } from '../../../../examples/swarm-program/expressiveness/reference/agensh/board.js';
import { ServiceDeployment } from './services.js';
import type { Packet, Sample } from '../../model.js';
async function status(base: string, path: string, authorization: string) {
  try {
    await api(base, path, 'GET', undefined, authorization);
    return 200;
  } catch (error) {
    if (error instanceof HttpFailure) return error.status;
    throw error;
  }
}
export async function identityProbe(p: Packet): Promise<Sample> {
  const deployment = new ServiceDeployment(join(p.work, 'services'));
  let identities: IdentityDirectory | undefined, board: ContextBoard | undefined;
  let result: Sample | undefined;
  try {
    await deployment.start();
    const start = p.input.start === undefined ? 0 : Number(p.input.start) * 1000,
      duration = p.input.duration === undefined ? 3600000 : Number(p.input.duration) * 1000,
      clock = new RunClock(start, duration);
    identities = new IdentityDirectory(join(p.work, 'identities.sqlite'), deployment.config, clock);
    if (p.id === 'A14') {
      for (const slot of ['worker1', 'worker2', 'worker3', 'worker4']) await identities.provision(slot);
      const before = await identities.rotate('worker1', 'before-cutoff', clock.refreshUntil - 1),
        at = await identities.rotate('worker3', 'at-cutoff', clock.refreshUntil),
        after = await identities.rotate('worker4', 'after-cutoff', clock.refreshUntil + 1);
      const retry = await identities.rotate('worker1', 'before-cutoff', clock.end),
        early = await identities.rotate('worker2', 'early-one', start + 1_000_000),
        second = await identities.rotate('worker2', 'early-two', start + 1_100_000);
      const delayed =
        !!before.admission &&
        clock.mayConnect(before.admission, clock.end) &&
        (await status(deployment.gitUrl, '/api/v1/user', 'token ' + before.gitToken)) === 200;
      result = {
        events: [
          {
            key: 'first',
            value: {
              before: before.retired ? 'retired' : 'admitted',
              at: at.retired ? 'retired' : 'admitted',
              after: after.retired ? 'retired' : 'admitted',
            },
          },
          { key: 'delayedConnect', value: delayed },
          { key: 'retry', value: before.username === retry.username ? 'same-account' : 'different-account' },
          { key: 'secondRetirement', value: second.retired ? 'rejected' : 'admitted' },
        ],
        raw: {
          generations: [before, at, after, retry, early, second].map((i) => ({
            slot: i.slot,
            generation: i.generation,
            retired: i.retired ?? false,
            admission: i.admission,
          })),
          delayed,
        },
      };
    } else {
      const original = await identities.provision(String(p.input.retire)),
        peer = await identities.provision('worker2');
      const dm = await api<{ id: string }>(
        deployment.mmUrl,
        '/api/v4/channels/direct',
        'POST',
        [original.mmId, peer.mmId],
        'Bearer ' + peer.mmToken,
      );
      board = new ContextBoard(join(p.work, 'board.sqlite'), () => 0);
      board.identity(original.slot, 'turn-old', original.username, original.generation);
      board.publish(original.slot, { type: 'FACT', content: String(p.input.checkpoint) });
      await api(
        deployment.gitUrl,
        '/api/v1/repos/team/main/contents/checkpoint.txt',
        'POST',
        {
          branch: 'main',
          message: 'Publish checkpoint',
          content: Buffer.from('published-checkpoint\n').toString('base64'),
        },
        deployment.gitAdmin,
      );
      const oldHome = join(p.work, 'private-' + original.username);
      await mkdir(oldHome, { mode: 0o700 });
      await writeFile(join(oldHome, 'context.txt'), 'old-marker\n', { mode: 0o600 });
      const next = await identities.rotate(original.slot, 'normal-retirement', 1_000);
      const newHome = join(p.work, 'private-' + next.username);
      await mkdir(newHome, { mode: 0o700 });
      board.identity(next.slot, 'turn-new', next.username, next.generation);
      const oldAuth = {
        gitea:
          (await status(deployment.gitUrl, '/api/v1/user', 'token ' + original.gitToken)) === 200
            ? 'allowed'
            : 'denied',
        mattermost:
          (await status(deployment.mmUrl, '/api/v4/users/me', 'Bearer ' + original.mmToken)) === 200
            ? 'allowed'
            : 'denied',
      };
      const oldTargets: string[] = [],
        targetCodes: number[] = [];
      for (const [channel, message] of [
        [dm.value.id, 'Can you continue?'],
        [deployment.channel, '@' + original.username + ' can you continue?'],
      ]) {
        try {
          await api(
            deployment.mmUrl,
            '/api/v4/posts',
            'POST',
            { channel_id: channel, message },
            'Bearer ' + peer.mmToken,
          );
          oldTargets.push('accepted');
          targetCodes.push(201);
        } catch (error) {
          if (!(error instanceof HttpFailure)) throw error;
          oldTargets.push('rejected');
          targetCodes.push(error.status);
        }
      }
      const staleWrites = ['PATCH_SUMMARY', 'RETIRE'].map(
        (type) =>
          board!.publish(original.slot, {
            type,
            content: type === 'PATCH_SUMMARY' ? 'files=x | idea=old | evidence=passed' : 'old session done',
            turn: 'turn-old',
          }).reason,
      );
      const content = await api<{ content: string }>(
        deployment.gitUrl,
        '/api/v1/repos/team/main/contents/checkpoint.txt',
        'GET',
        undefined,
        deployment.gitAdmin,
      );
      result = {
        events: [
          {
            key: 'identities',
            value: [original, next].map((i) => ({ worker: i.slot, generation: i.generation })),
          },
          { key: 'oldAuth', value: oldAuth },
          { key: 'oldTargets', value: oldTargets },
          { key: 'staleWrites', value: staleWrites },
          {
            key: 'publicHistory',
            value: {
              boardCount: board.count,
              repositoryText: Buffer.from(content.value.content, 'base64').toString('utf8'),
            },
          },
          { key: 'privateContext', value: await readdir(newHome) },
        ],
        raw: {
          original: { slot: original.slot, username: original.username, generation: original.generation },
          replacement: { slot: next.slot, username: next.username, generation: next.generation },
          targetCodes,
          oldPrivatePresent: (await readdir(oldHome)).includes('context.txt'),
          replacementPrivate: await readdir(newHome),
          publicRows: board.history(),
        },
      };
    }
  } finally {
    board?.close();
    identities?.close();
    await deployment.close();
  }
  if (!result) throw Error('Identity probe produced no observations');
  result.raw.released = deployment.closed;
  return result;
}
