import { defineSwarm, type AgentPort, type Json, type Medium } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';

const id = (requestId: string) => ({ requestId });
const initial = (requestId: string) => ({ requestId, ifVersion: 0 });
const stream = { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['work'] } } as const;

async function bound(port: AgentPort, name: string): Promise<Medium> {
  const binding = (await port.bindings()).find(b => b.name === name);
  if (!binding) throw Error('Missing binding');
  return binding.medium;
}

// Bootstrap each peer once. Use an operator stop or deadline for this open-ended Program.
// Choose a size that fits both the member limit and the initial activation queue.
type Team = { size: number; goal: string };
export const peers = defineSwarm<Team>({
  name: 'peers',
  async setup(env, { size, goal }) {
    const work = await env.mount('inbox', stream, id('mount'));
    for (let i = 0; i < size; i++) {
      const peer = await env.spawn({ name: 'peer-' + i, profile: 'peer' }, id('spawn-' + i));
      await env.bind(peer, work, [{ topic: 'work', ops: ['read', 'subscribe', 'append'] }], initial('rights-' + i));
      await env.activate(peer, goal, id('boot-' + i));
    }
  },
});

// Register the returned script on the peer profile. Each peer chooses whether to listen.
// A listener may see its own writes. Use the change ID to deduplicate effects on redelivery.
export function peerScript(
  decide: (goal: Json) => Promise<{ listen: boolean; contribution?: Json }>,
  processOne: (value: Json, changeId: string) => Promise<void>,
) {
  return async (port: AgentPort) => {
    if (port.cause.kind === 'start') {
      const medium = await bound(port, 'inbox');
      const choice = await decide(port.cause.value);
      if (choice.listen) {
        await port.wakeOnSelf({ source: { medium, topic: 'work' }, after: 'beginning' }, id('follow'));
      }
      if (choice.contribution !== undefined) {
        await port.invoke(medium, 'append', { topic: 'work', data: choice.contribution }, id('publish'));
      }
      return; // Release the permit while waiting.
    }
    if (port.cause.kind !== 'change') return;
    const { wake } = port.cause;
    const page = await port.changes(wake, { limit: 16 });
    for (const item of page.items) await processOne(item.data, item.id);
    await port.ack(wake.subscription, page.proof, id('ack-' + port.activation.id));
  };
}

// Optional policy. The same setup and scripts work without this controller.
export const supervised = defineSwarm<Team>({
  name: 'supervised',
  setup: peers.setup,
  async controller(env) {
    const { state, cursor, coverage } = await env.snapshot();
    if (coverage !== 'complete') throw Error('Incomplete monitoring history');
    const end = () => env.finish({ reason: 'observed-failure' }, id('end-early'));
    if (state && typeof state === 'object' && 'failedActivations' in state && state.failedActivations) {
      return end();
    }
    for await (const fact of env.watch(env.run, { after: cursor, signal: env.signal })) {
      if (fact.kind === 'activation.failed') return end();
    }
  },
});

// Two Mediums have a topic named work. Only a claim on the second one finishes the Run.
export const delegated = defineSwarm<string>({
  name: 'delegated',
  async setup(env, goal) {
    const inbox = await env.mount('inbox', stream, id('inbox'));
    const claims = await env.mount(
      'claims',
      {
        adapter: 'first-owner',
        ownership: 'owned',
        config: {},
        requires: ['conditionalWrite', 'atomicReceipt'],
      },
      id('claims'),
    );
    const lead = await env.spawn({ name: 'lead', profile: 'lead' }, id('lead'));
    await env.bind(lead, inbox, [{ topic: 'work', ops: ['append', 'read'] }], initial('inbox-access'));
    await env.bind(lead, claims, [{ topic: 'work', ops: ['claim'] }], initial('claims-access'));
    await env.delegate(
      {
        name: 'assist',
        issuer: lead,
        profile: 'helper',
        maxChildren: 1,
        allowInitialStart: true,
        childGrants: [
          { name: 'read', medium: inbox, grants: [{ topic: 'work', ops: ['read'] }] },
          { name: 'claim', medium: claims, grants: [{ topic: 'work', ops: ['claim'] }] },
        ],
      },
      id('allow-helper'),
    );
    await env.finishOn({ medium: claims, topic: 'work' }, id('finish'));
    await env.activate(lead, goal, id('start'));
  },
});

const firstOwner: ManagedDefinition = {
  manifest: { claim: { topic: 'work', effect: 'write' } },
  run(tx, action) {
    if (tx.get('owner') !== undefined) throw Error('CONFLICT');
    const result = { owner: action.subject, source: action.input };
    tx.put('owner', result);
    tx.append('work', result);
    return result;
  },
};

export async function runDelegated(goal: string) {
  const provider = localProvider();
  const host = createHost({
    managed: { 'first-owner': firstOwner },
    profiles: {
      lead: {
        provider,
        executor: scriptExecutor(async port => {
          if (port.cause.kind !== 'start') return;
          const inbox = await bound(port, 'inbox');
          await port.invoke(inbox, 'append', { topic: 'work', data: port.cause.value }, id('publish'));
          const child = await port.spawn('assist', id('helper'));
          await port.bind(child, 'assist', 'read', initial('read-task'));
          await port.bind(child, 'assist', 'claim', initial('claim-task'));
          await port.startChild(child, 'assist', id('start-helper'));
        }),
      },
      helper: {
        provider,
        delegable: true,
        executor: scriptExecutor(async port => {
          const source = { medium: await bound(port, 'inbox'), topic: 'work' };
          const [task] = (await port.readTopic(source, { after: 'beginning', limit: 1 }, id('read'))).items;
          await port.invoke(await bound(port, 'claims'), 'claim', task.id, id('claim-' + task.id));
        }),
      },
    },
  });
  const handle = await host.start(
    delegated,
    goal,
    {
      maxMembers: 2,
      maxConcurrent: 1,
      maxQueue: 2,
      maxSubscriptions: 0,
      maxActivations: 2,
      maxRedeliveries: 0,
      deadlineMs: 5000,
      turnMs: 2000,
    },
    id('run'),
  );
  return handle.result();
}
