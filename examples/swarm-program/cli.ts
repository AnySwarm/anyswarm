// Copy this module to an ESM project with @anyswarm/core installed.
// anyswarm run ./cli.ts --input '"draft"' --record review.json
import { defineSwarm, type SafetyEnvelope } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import type { HostOptions } from '@anyswarm/core/run';

const readers = 3;
const id = (requestId: string) => ({ requestId });

// Only a complete set of independent measurements produces a terminal change.
// A retried measurement cannot count twice, even with a different request ID.
const measurements: ManagedDefinition = {
  manifest: { submit: { topic: 'complete', effect: 'write' } },
  run(tx, { subject, input }) {
    if (tx.get(subject) !== undefined) throw Error('CONFLICT');
    tx.put(subject, input);
    const count = Number(tx.get('count') ?? 0) + 1;
    tx.put('count', count);
    if (count === readers) tx.append('complete', { count });
    return count;
  },
};

export const options: HostOptions = {
  managed: { measurements },
  profiles: {
    reader: {
      provider: localProvider(),
      executor: scriptExecutor(async port => {
        if (port.cause.kind !== 'change') return;
        const { wake } = port.cause;
        const { items, proof } = await port.changes(wake, { limit: 1 });
        const target = (await port.bindings()).find(binding => binding.name === 'results')!;
        const reply = await port.invoke(target.medium, 'submit', String(items[0].data).length, id('submit-' + items[0].id));
        // The final submission closes the Run immediately.
        if (reply.value !== readers) await port.ack(wake.subscription, proof, id('ack-' + port.activation.id));
      }),
    },
  },
};

export const limits: SafetyEnvelope = {
  maxMembers: readers, maxConcurrent: 2, maxQueue: readers,
  maxSubscriptions: readers, maxActivations: 6, maxRedeliveries: 1,
  deadlineMs: 10000, turnMs: 2000,
};

export default defineSwarm<string | null>({
  name: 'measurements',
  async setup(env, input) {
    if (input !== null && (typeof input !== 'string' || !input)) throw Error('Expected nonempty text');
    const drafts = await env.mount('drafts', {
      adapter: 'm1.stream', ownership: 'owned', config: { topics: ['draft'] },
    }, id('drafts'));
    const results = await env.mount('results', {
      adapter: 'measurements', ownership: 'owned', config: {}, requires: ['atomicReceipt', 'conditionalWrite'],
    }, id('results'));
    for (let i = 0; i < readers; i++) {
      const member = await env.spawn({ name: 'reader-' + i, profile: 'reader' }, id('spawn-' + i));
      await env.bind(member, drafts, [{ topic: 'draft', ops: ['read', 'subscribe'] }], { requestId: 'in-' + i, ifVersion: 0 });
      await env.bind(member, results, [{ topic: 'complete', ops: ['submit'] }], { requestId: 'out-' + i, ifVersion: 0 });
      await env.wakeOn(member, { source: { medium: drafts, topic: 'draft' }, after: 'now' }, id('watch-' + i));
    }
    await env.finishOn({ medium: results, topic: 'complete' }, id('finish'));
    await env.invoke(drafts, 'append', { topic: 'draft', data: input ?? 'sample' }, id('seed'));
  },
});
