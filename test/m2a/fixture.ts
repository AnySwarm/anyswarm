import { defineSwarm, type SafetyEnvelope } from '../../src/build/index.js';
import type { ManagedDefinition } from '../../src/contracts/ports.js';

export const req = (requestId: string) => ({ requestId });
export const limits: SafetyEnvelope = {
  maxMembers: 1, maxConcurrent: 1, maxQueue: 2, maxSubscriptions: 1,
  maxActivations: 3, maxRedeliveries: 0, turnMs: 3_000, deadlineMs: 7_000,
};

export const producer = defineSwarm<string>({
  name: 'publish',
  async setup(p, input) {
    const b = await p.mount('board', { adapter: 'board', config: {}, ownership: 'owned' }, req('board'));
    const a = await p.spawn({ name: 'worker', profile: 'worker' }, req('worker'));
    await p.bind(a, b, [{ topic: 'out', ops: ['append'] }], { requestId: 'grant', ifVersion: 0 });
    await p.finishOn({ medium: b, topic: 'out' }, req('finish'));
    await p.activate(a, input, req('activate'));
  },
  async controller(c) {
    const snapshot = await c.snapshot();
    for await (const event of c.watch(c.run, { after: snapshot.cursor, signal: c.signal })) {
      if (event.kind === 'activation.failed' || event.kind === 'activation.unknown') {
        throw Error('The worker failed before committing');
      }
    }
  },
});

export function board(expected: string, writes: string[]): ManagedDefinition {
  return {
    manifest: { append: { effect: 'write', topic: 'out' }, privateWrite: { effect: 'write', topic: 'private' } },
    run(tx, cmd) {
      const data = (cmd.input as { data: string }).data;
      if (data !== expected) throw Error('Unexpected worker result');
      writes.push(cmd.operationId);
      return tx.append('out', data);
    },
  };
}
