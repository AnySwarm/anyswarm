// Explicit operation. Calling reviewRevisions may send both drafts to your
// configured Codex provider and incur four or more model requests.
import { defineSwarm, type Json, type Medium, type StartAt, type Sub } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { directoryProvider } from '@anyswarm/core/process';
import { codexSessionExecutor, type CodexSessionOptions } from '@anyswarm/core/codex';

const request = (requestId: string) => ({ requestId });
const reviewers = [
  { name: 'correctness', instructions: 'Find subtle correctness errors. Compare revisions within this thread.' },
  { name: 'cost', instructions: 'Review runtime and memory cost. Compare revisions within this thread.' },
] as const;

export async function reviewRevisions(
  root: string,
  before: string,
  after: string,
  backend: Pick<CodexSessionOptions, 'binary' | 'codexHome' | 'model'> = {},
) {
  const provider = directoryProvider({ root });
  const profiles = Object.fromEntries(reviewers.map(({ name, instructions }) => [name, {
    provider,
    executor: codexSessionExecutor({ ...backend, root, instructions, medium: 'reviews', topic: name }),
  }]));
  const host = createHost({ profiles });
  let reviews: Medium;
  const subscriptions: Sub[] = [];
  const program = defineSwarm<readonly string[]>({
    name: 'revision-review',
    async setup(s, drafts) {
      reviews = await s.mount('reviews', {
        adapter: 'm1.stream', ownership: 'owned',
        config: { topics: ['drafts', ...reviewers.map(r => r.name)] },
        requires: ['orderedChanges', 'atomicReceipt', 'commitFence'],
      }, request('mount'));
      for (const { name } of reviewers) {
        const reader = await s.spawn({ name, profile: name }, request('spawn-' + name));
        await s.bind(reader, reviews, [
          { topic: 'drafts', ops: ['read', 'subscribe'] },
          { topic: name, ops: ['append'] },
        ], { requestId: 'grant-' + name, ifVersion: 0 });
        subscriptions.push(await s.wakeOn(reader, { source: { medium: reviews, topic: 'drafts' }, after: 'now' }, request('wake-' + name)));
      }
      for (const [i, draft] of drafts.entries())
        await s.invoke(reviews, 'append', { topic: 'drafts', data: { revision: i, draft } }, request('draft-' + i));
    },
    async controller(c, drafts) {
      // A review is complete only when every reviewer has confirmed both drafts.
      // Recheck authoritative state. Notifications alone cannot establish progress.
      while (!c.signal.aborted) {
        const { cursor } = await c.snapshot();
        let caughtUp = true;
        for (const sub of subscriptions) {
          const { state } = await c.snapshot(sub);
          if (!state || typeof state !== 'object' || !('status' in state) || state.status !== 'live' ||
              !('acked' in state) || !('through' in state)) throw Error('Reviewer cannot advance');
          if (state.acked !== state.through) caughtUp = false;
        }
        if (caughtUp) {
          const results: Record<string, Json[]> = {};
          for (const { name } of reviewers) {
            const replies: Json[] = [];
            let after: StartAt = 'beginning';
            for (;;) {
              const page = await c.readTopic({ medium: reviews, topic: name }, { after, limit: drafts.length },
                request('results-' + name + '-' + replies.length));
              replies.push(...page.items.map(item => item.data));
              if (!page.hasMore) break;
              if (!page.items.length || replies.length >= drafts.length) throw Error('Unexpected review page');
              after = page.through;
            }
            if (replies.length !== drafts.length) throw Error('Incomplete review');
            results[name] = replies;
          }
          return c.finish(results, request('done'));
        }
        for await (const event of c.watch(c.run, { after: cursor, signal: c.signal })) {
          if (event.kind.startsWith('subscription.') || event.kind === 'activation.failed') break;
        }
      }
    },
  });
  const handle = await host.start(program, [before, after], {
    maxMembers: 2, maxConcurrent: 2, maxSubscriptions: 2, maxQueue: 2,
    maxActivations: 4, maxRedeliveries: 0, turnMs: 120_000, deadlineMs: 300_000,
  }, request('review'));
  return handle.result();
}
