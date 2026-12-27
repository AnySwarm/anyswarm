import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Media } from '../../src/media/index.js';

test('hot statements are prepared once per connection and never reuse an earlier authorization or receipt', async t => {
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare');
  const a = new Media({ runId: 'one' });
  const b = new Media({ runId: 'two' });
  t.after(() => { a.close(); b.close(); });
  const append = async (media: Media, run: string) => {
    const medium = { run, generation: 1, kind: 'medium', id: 'shared' } as const;
    media.mount(medium, { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['x', 'y'] } });
    const step = async (n: number) => {
      const topic = n % 2 === 0 ? 'x' : 'y';
      const subject = 'agent-' + n;
      const operationId = 'work-' + n;
      const action = {
        medium, subject, generation: 1, grantVersion: 1, op: 'append', operationId, attemptId: operationId,
        input: { topic, data: run + n }, signal: new AbortController().signal,
      };
      let checks = 0;
      const result = await media.invoke(action, 'publish', () => { checks++; });
      assert.equal(checks, 2);
      assert.equal(result.effect, 'committed');
      assert.equal(media.lookup({ requestId: 'publish' }, subject, 1)?.operationId, operationId);
      assert.equal(media.lookup({ operationId }, 'other', 1), undefined);
      const items = media.readTopic({ medium, topic }, { after: 'beginning', limit: 16 }).items;
      assert.equal(items.at(-1)?.data, run + n);
      await assert.rejects(media.invoke(action, 'publish', () => { throw Error('revoked'); }), /revoked/);
    };
    await step(0);
    const warmed = prepare.mock.callCount();
    for (let i = 1; i < 16; i++) await step(i);
    assert.equal(prepare.mock.callCount(), warmed);
  };
  await append(a, 'one');
  const first = prepare.mock.callCount();
  a.close();
  await append(b, 'two');
  assert.ok(prepare.mock.callCount() > first);
});
