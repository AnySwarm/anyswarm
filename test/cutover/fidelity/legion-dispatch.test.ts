import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rejectedDispatch } from '../../../benchmarks/fidelity/candidate/legion-rejection.js';
import { openRecord } from '@anyswarm/core/analysis';

test('executor refusal preserves ordinary cadence, wake allowance and final retry without delivering a prompt', async () => {
  const sample = await rejectedDispatch({
    id: 'L11',
    vector: 'executorRejection',
    input: {},
    work: '',
    seed: 'dispatch',
    variant: 'default',
  });
  const timeline = sample.events[0].value as Array<Record<string, unknown>>;
  assert.deepEqual(
    timeline.map((row) => [row.at, row.rounds, row.wakes, row.finalSent, row.finalDone]),
    [
      [600000, 4, 0, 0, 0],
      [702000, 4, 0, 0, 0],
      [703000, 4, 0, 0, 0],
      [724000, 4, 1, 0, 0],
      [7799999, 8, 1, 0, 0],
      [7800001, 8, 1, 4, 0],
      [7801000, 8, 1, 4, 4],
    ],
  );
  assert.equal(sample.raw.attempts.filter((attempt) => !attempt.accepted).length, 6);
  assert.equal(sample.raw.received.length, 13);
  assert.equal(sample.raw.received[0].at, 600000);
  assert.equal(sample.raw.report.resources, 'released');
  assert.equal(openRecord(Buffer.from(sample.records[0])).verify().verdict, 'consistent');
});
