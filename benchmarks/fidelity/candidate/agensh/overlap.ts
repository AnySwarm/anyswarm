import { join } from 'node:path';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import {
  ContextBoard,
  type Note,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/board.js';
import { collaborationProgram } from '../../../../examples/swarm-program/expressiveness/reference/agensh/program.js';
import type { Packet, Sample } from '../../model.js';
export async function overlapProbe(p: Packet): Promise<Sample> {
  const board = new ContextBoard(join(p.work, 'context.sqlite'), () => 100_000_000),
    actors = new Map<string, string>(),
    ready = Promise.withResolvers<void>();
  let published = 0;
  const readers: string[] = [],
    choices: string[] = [];
  const { program } = collaborationProgram({
    members: ['worker1', 'worker2'].map((name) => ({
      name,
      profile: 'peer',
      input: { task: String(p.input.task) },
    })),
    onMember: (member, spec) => actors.set(member.id, spec.name),
  });
  const executor = scriptExecutor(async (port) => {
    const binding = (await port.bindings()).find((b) => b.name === 'context');
    if (!binding) throw Error('Missing context grant');
    if (port.cause.kind !== 'start') throw Error('Expected initial work');
    const task = String((port.cause.value as { task: string }).task),
      name = actors.get(port.self.id)!;
    await port.invoke(binding.medium, 'publish', { type: 'CLAIM', content: task }, { requestId: 'claim' });
    if (++published === 2) ready.resolve();
    await ready.promise;
    const result = await port.invoke(binding.medium, 'read', {}, { requestId: 'read' });
    readers.push(name);
    const claims = (result.value as Note[]).filter((n) => n.type === 'CLAIM' && n.content === task);
    if (claims.length > 1 && name !== claims[0].thread_id) choices.push('tokenize');
  });
  const host = createHost({
    profiles: { peer: { provider: localProvider(), executor } },
    attached: { context: () => board.adapter(actors) },
  });
  const handle = await host.start(
    program,
    null,
    {
      maxMembers: 2,
      maxConcurrent: 2,
      maxQueue: 2,
      maxActivations: 2,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
      turnMs: 5000,
      deadlineMs: 15000,
    },
    { requestId: 'overlap' },
  );
  try {
    const snapshot = await handle.snapshot();
    if (!(snapshot.state as { quiescent?: boolean }).quiescent)
      for await (const event of handle.watch(handle.run, { after: snapshot.cursor })) {
        if (event.kind === 'activation.failed') throw Error('Controlled member failed');
        if (event.kind === 'run.quiescent' || event.kind === 'run.ended') break;
      }
    await handle.stop({ requestId: 'cleanup' });
    const report = await handle.result();
    const bytes = await handle.exportRecord();
    if (openRecord(bytes).verify().verdict !== 'consistent' || report.resources !== 'released')
      throw Error('Invalid run evidence');
    return {
      events: [
        {
          key: 'claims',
          value: board
            .read()
            .filter((n) => n.type === 'CLAIM')
            .map((n) => n.thread_id)
            .sort(),
        },
        { key: 'readers', value: readers.sort() },
        { key: 'nextChoice', value: choices[0] },
      ],
      raw: { board: board.history(), report },
      records: [Buffer.from(bytes).toString('utf8')],
    };
  } finally {
    await handle.stop({ requestId: 'final-cleanup' });
    board.close();
  }
}
