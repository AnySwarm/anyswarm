import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost, defineSwarm } from '@anyswarm/core';
import { managedState } from '@anyswarm/core/adapters';
import { limits, request } from '../../../examples/swarm-program/expressiveness/common.js';

test('retry a proved managed rollback with the same operation, but never replay a charged rejection', async () => {
  const mirror = managedState(0);
  const ops: string[] = [];
  const attempts: string[] = [];
  const host = createHost({
    profiles: {},
    managed: {
      meter: {
        manifest: { attempt: { topic: 'state', effect: 'write' } },
        run(tx, cmd) {
          ops.push(cmd.operationId);
          attempts.push(cmd.attemptId);
          const count = Number(tx.get('count') ?? 0) + 1;
          tx.put('count', count);
          mirror.stage(tx, count);
          if (ops.length === 1) throw Object.assign(Error('busy'), { code: 'FULL' });
          return { count, status: 'rejected' };
        },
      },
    },
  });
  const handle = await host.start(
    defineSwarm<null>({
      name: 'retry-meter',
      async setup(s) {
        const m = await s.mount(
          'meter',
          { adapter: 'meter', ownership: 'owned', config: {} },
          request('mount'),
        );
        const attempt = (input: string) => s.invoke(m, 'attempt', input, request('one'));
        await assert.rejects(attempt('a'), { code: 'FULL' });
        assert.equal(mirror.value, 0);
        assert.equal((await s.lookup(request('one'))).effect, 'not_committed');
        await assert.rejects(attempt('other'), { code: 'CONFLICT' });
        const replies = await Promise.all([attempt('a'), attempt('a'), attempt('a')]);
        assert.ok(replies.every((row) => row.operationId === ops[0]));
        assert.deepEqual(replies[0].value, { count: 1, status: 'rejected' });
      },
      async controller(c) {
        await c.finish('done', request('finish'));
      },
    }),
    null,
    limits(1),
    request('start'),
  );
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(mirror.value, 1);
  assert.equal(ops.length, 2);
  assert.equal(new Set(ops).size, 1);
  assert.equal(new Set(attempts).size, 2);
});
