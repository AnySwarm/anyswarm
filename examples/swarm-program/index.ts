import { defineSwarm, type SafetyEnvelope } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';

const id = (requestId: string) => ({ requestId });
const limits: SafetyEnvelope = {
  maxMembers: 2,
  maxActivations: 4,
  maxConcurrent: 1,
  maxQueue: 2,
  maxSubscriptions: 1,
  maxRedeliveries: 1,
  deadlineMs: 5_000,
  turnMs: 2_000,
};

export const review = defineSwarm<{ draft: string }>({
  name: 'review',
  async setup(env, input) {
    const work = await env.mount(
      'work',
      {
        adapter: 'm1.stream',
        ownership: 'owned',
        config: { topics: ['drafts', 'final'] },
        requires: ['orderedChanges', 'commitFence', 'atomicReceipt'],
      },
      id('mount'),
    );
    const writer = await env.spawn({ name: 'first', profile: 'writer' }, id('writer'));
    const reviewer = await env.spawn({ name: 'second', profile: 'reviewer' }, id('reviewer'));
    await env.bind(writer, work, [{ topic: 'drafts', ops: ['append'] }], { requestId: 'write', ifVersion: 0 });
    await env.bind(
      reviewer,
      work,
      [
        { topic: 'drafts', ops: ['read', 'subscribe'] },
        { topic: 'final', ops: ['append'] },
      ],
      { requestId: 'review', ifVersion: 0 },
    );
    await env.wakeOn(reviewer, { source: { medium: work, topic: 'drafts' }, after: 'now' }, id('watch'));
    await env.finishOn({ medium: work, topic: 'final' }, id('finish'));
    await env.activate(writer, input.draft, id('seed'));
  },
});

/** Trusted local scripts make the example deterministic and independent of model credentials. */
export async function runReview(draft: string) {
  const provider = localProvider();
  const host = createHost({
    profiles: {
      writer: {
        provider,
        executor: scriptExecutor(async port => {
          if (port.cause.kind !== 'start') return;
          const [work] = await port.bindings();
          await port.invoke(work.medium, 'append', { topic: 'drafts', data: port.cause.value }, id('draft'));
        }),
      },
      reviewer: {
        provider,
        executor: scriptExecutor(async port => {
          if (port.cause.kind !== 'change') return;
          const { wake } = port.cause;
          const [item] = (await port.changes(wake, { limit: 1 })).items;
          // The first final commit closes this Run. Continuing consumers ack their page instead.
          await port.invoke(
            wake.source.medium,
            'append',
            {
              topic: 'final',
              data: { source: item.id, length: String(item.data).length },
            },
            id('review-' + item.id),
          );
        }),
      },
    },
  });
  const handle = await host.start(review, { draft }, limits, id('run'));
  const summary = await handle.result();
  const record = openRecord(await handle.exportRecord());
  return { summary, verification: record.verify() };
}
