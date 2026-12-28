import { defineSwarm, type Agent, type ObservationCursor } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { request } from '../../../../examples/swarm-program/expressiveness/common.js';
type Job = { run: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void };
/** Controlled engineering members. Each task executes within its own live
 * activation, retaining real Git processes and storage effects. */
export async function memberHarness(names: readonly string[]) {
  const agents = new Map<string, Agent>(),
    queues = new Map(
      names.map((name) => [
        name,
        { jobs: [] as Job[], closed: false, wake: undefined as undefined | (() => void) },
      ]),
    );
  const ready = Promise.withResolvers<void>();
  let count = 0;
  let after: ObservationCursor;
  const executor = scriptExecutor(async (port) => {
    const actor = names.find((name) => agents.get(name)?.id === port.self.id)!;
    const queue = queues.get(actor)!;
    if (++count === names.length) ready.resolve();
    while (!queue.closed || queue.jobs.length) {
      if (!queue.jobs.length) {
        await new Promise<void>((resolve) => (queue.wake = resolve));
        continue;
      }
      const job = queue.jobs.shift()!;
      try {
        job.resolve(await job.run());
      } catch (error) {
        job.reject(error);
      }
    }
  });
  const host = createHost({ profiles: { peer: { provider: localProvider(), executor } } });
  const program = defineSwarm<null>({
    name: 'git-compiler-engineering',
    async setup(s) {
      for (const name of names) {
        const member = await s.spawn({ name, profile: 'peer' }, request('join-' + name));
        agents.set(name, member);
      }
      after = (await s.snapshot()).cursor;
      for (const name of names)
        await s.activate(
          agents.get(name)!,
          'Perform the supplied local Git protocol action.',
          request('start-' + name),
        );
    },
    async controller(c) {
      let settled = 0;
      for await (const fact of c.watch(c.run, { after, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Compiler engineering member failed');
        if (fact.kind === 'activation.settled' && ++settled === names.length)
          return c.finish({ members: settled }, request('complete'));
      }
    },
  });
  const handle = await host.start(
    program,
    null,
    {
      maxMembers: names.length,
      maxConcurrent: names.length,
      maxQueue: names.length,
      maxActivations: names.length,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
      turnMs: 180_000,
      deadlineMs: 240_000,
    },
    request('compiler'),
  );
  await ready.promise;
  return {
    handle,
    agents,
    perform<T>(name: string, run: () => Promise<T>): Promise<T> {
      const queue = queues.get(name);
      if (!queue) throw Error('Unknown engineering actor');
      return new Promise((resolve, reject) => {
        queue.jobs.push({ run, resolve: resolve as (value: unknown) => void, reject });
        queue.wake?.();
      });
    },
    async close() {
      for (const queue of queues.values()) {
        queue.closed = true;
        queue.wake?.();
      }
      const report = await handle.result();
      if (report.execution !== 'stopped' || report.resources !== 'released')
        throw Error('Compiler engineering resources unresolved');
      return { report, record: Buffer.from(await handle.exportRecord()).toString('utf8') };
    },
  };
}
