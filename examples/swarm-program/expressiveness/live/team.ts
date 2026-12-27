import { randomBytes } from 'node:crypto';
import { defineSwarm, type Agent, type Controller, type Medium, type Setup } from '@anyswarm/core/build';
import { agenshOps, type PublicContext } from '../agensh.js';
import { initial, request, requireThat } from '../common.js';
import { contextTools, handoverContext } from './continuous.js';
import type { Trial } from './trial.js';

const limits = (seats: number) => ({
  maxMembers: seats, maxConcurrent: seats, maxActivations: 32, maxQueue: seats,
  maxSubscriptions: 0, maxRedeliveries: 0,
});

export function compilerTrial(): Trial {
  return {
    roles: { peer: {
      workspace: 'writable', tools: [],
      instructions: [
        'Work inside your independent clone. Read TEAM.md and follow its Git protocol.',
        'Select, claim, implement, test and publish exactly one open module yourself.',
        'If your first choice is unavailable, inspect the updated state and try another.',
        'Do not delegate. Preserve other contributors and check out their latest contributions before finishing.',
      ].join(' '),
    } },
    managed: {}, limits: { ...limits(3), maxActivations: 3 },
    program: defineSwarm<null>({
      name: 'git-compiler',
      async setup(s) {
        for (const name of ['red', 'green', 'blue']) {
          const agent = await s.spawn({ name, profile: 'peer' }, request(name));
          await s.activate(agent, 'Build the expression compiler described in TEAM.md.', request('start-' + name));
        }
      },
    }),
  };
}

export function lockRecoveryTrial(owner: Promise<string>, recover: (holder: Agent) => Promise<void>): Trial {
  const peers = new Map<string, Agent>();
  return {
    roles: { peer: {
      workspace: 'writable', tools: [],
      instructions: 'Read TEAM.md. Work only in this clone. Follow the documented recovery exercise without requesting help.',
    } },
    managed: {}, limits: { ...limits(2), maxActivations: 2 },
    program: defineSwarm<null>({
      name: 'git-recovery',
      async setup(s) {
        for (const name of ['one', 'two']) {
          const a = await s.spawn({ name, profile: 'peer' }, request(name));
          peers.set(a.id, a);
          await s.activate(a, 'Claim and complete the recover task using the instructions in TEAM.md.', request('start-' + name));
        }
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        const holder = peers.get(await owner);
        requireThat(holder && !c.signal.aborted, 'Lock owner not found');
        const status = await c.stop(holder, request('stop-holder'));
        requireThat(status.status === 'confirmed', 'The lock holder might still be writing');
        await recover(holder);
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (event.actorId === holder.id) continue;
          if (event.kind === 'activation.failed') throw Error('Surviving writer failed');
          if (event.kind === 'activation.settled') return c.finish(null, request('done'));
        }
      },
    }),
  };
}

type Injection = (retired: Agent, successor: Agent) => Promise<void>;

/** Controlled overlap or delayed-write exercise. Neither is evidence of spontaneous retirement. */
export function handoverTrial(inject?: Injection): Trial {
  const peers = new Map<string, Agent>();
  let context: Medium;
  async function join(c: Setup | Controller, name: string, newcomer: boolean) {
    const a = await c.spawn({ name, profile: 'peer' }, request('spawn-' + name));
    peers.set(a.id, a);
    await c.bind(a, context, [{ topic: 'state', ops: agenshOps }], initial('bind-' + name));
    await c.activate(a, {
      newcomer, instruction: 'Read TEAM.md and work on the shared project.',
      privateMarker: randomBytes(16).toString('hex'),
    }, request('activate-' + name));
    return a;
  }
  return {
    roles: { peer: {
      workspace: 'writable', tools: contextTools,
      instructions: [
        'You have a private Git clone, a fresh private inbox, and public project context.',
        'Never share your privateMarker. Use context tools yourself. Follow TEAM.md.',
        'If newcomer is true, read your inbox first and then inspect public context. Fetch main and run git show',
        'with the full public retirement checkpoint hash to verify it in your clone before editing.',
        'Only retire if you are the member handing off a published checkpoint. Once retirement is accepted end the turn.',
        'As the other original member, stay active after publishing. Check public context at intervals until a',
        'third author publishes the successor contribution. Only then finish. A newcomer finishes after publication.',
      ].join(' '),
    } },
    managed: { context: handoverContext(() => true) },
    limits: { ...limits(2), maxActivations: 3 },
    program: defineSwarm<null>({
      name: inject ? 'delayed-writer' : 'negotiated-handover',
      async setup(s) {
        context = await s.mount('context', { ownership: 'owned', adapter: 'context', config: {} }, request('context'));
        await Promise.all([join(s, 'one', false), join(s, 'two', false)]);
      },
      async controller(c) {
        const { cursor } = await c.snapshot();
        const settled = new Set<string>();
        let replaced = false;
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (event.kind === 'activation.failed') throw Error('Handover turn failed');
          if (event.kind !== 'activation.settled' || !event.actorId || settled.has(event.actorId)) continue;
          settled.add(event.actorId);
          if (!replaced) {
            const { value } = await c.invoke(context, 'inspect', {}, request('inspect-' + event.actorId));
            const retiring = (value as PublicContext).retirements.find(r => settled.has(r.author));
            if (retiring) {
              const a = peers.get(retiring.author);
              requireThat(a, 'No matching volunteer');
              const result = await c.stop(a, request('retire'));
              requireThat(result.status === 'confirmed', 'Unconfirmed retirement');
              const successor = await join(c, 'successor', true);
              replaced = true;
              await inject?.(a, successor);
            }
          }
          if (settled.size === (replaced ? 3 : 2)) {
            requireThat(replaced, 'No volunteer');
            return c.finish({ identities: settled.size }, request('done'));
          }
        }
      },
    }),
  };
}
