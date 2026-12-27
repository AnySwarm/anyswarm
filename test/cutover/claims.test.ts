import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost, type Json } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import program, { deployment, limits } from '../../examples/swarm-program/claims.js';

for (const maxConcurrent of [1, 2]) {
  test(`claims fence one task and preserve the other with ${maxConcurrent} execution permits`, async () => {
    const reviews: Json[] = [];
    const host = createHost(deployment(value => reviews.push(value)));
    const handle = await host.start(program, null, { ...limits, maxConcurrent }, { requestId: 'run' });
    const report = await handle.result();
    assert.equal(report.outcome, 'completed');
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    const record = openRecord(await handle.exportRecord());
    assert.equal(record.verify().verdict, 'consistent');
    const commits = [...record.history({ kind: 'medium.committed' })];
    const conflicts = [...record.history({ kind: 'command.rejected' })];
    assert.deepEqual(commits.map(e => (e.data as { op: string }).op), ['notify', 'accept']);
    const [replacement, original] = commits;
    assert.notEqual(replacement.actorId, original.actorId);
    assert.deepEqual(conflicts.map(e => [e.actorId, e.data]), [
      [replacement.actorId, { code: 'CONFLICT' }],
      [replacement.actorId, { code: 'CONFLICT' }],
      [replacement.actorId, { code: 'CONFLICT' }],
      [original.actorId, { code: 'CONFLICT' }],
      [original.actorId, { code: 'CONFLICT' }],
    ]);
    assert.ok(conflicts[2].seq < replacement.seq && replacement.seq < conflicts[3].seq);
    assert.ok(conflicts[4].seq < original.seq);
    assert.equal(reviews.length, 1);
    const { draft, index } = reviews[0] as Record<string, { operationId: string }>;
    assert.deepEqual(reviews, [{
      draft: { owner: replacement.actorId, epoch: 2, result: 'revised', operationId: draft.operationId },
      index: { owner: original.actorId, epoch: 1, result: 'indexed', operationId: index.operationId },
    }]);
    const ids = [draft.operationId, index.operationId, replacement.operationId!, original.operationId!];
    assert.equal(new Set(ids).size, 4);
    for (const operationId of ids) {
      const receipt = await handle.lookup({ operationId });
      assert.equal(receipt.effect, 'committed');
      assert.equal(receipt.receiptRef, operationId);
    }
  });
}
