import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBoard, verifyBoard } from '../../../examples/swarm-program/expressiveness/board.js';
import { runSingle } from '../../../examples/swarm-program/expressiveness/single.js';

test('expressiveness single input has one dispatch and one committed result', async () => {
  const result = await runSingle('hello');
  assert.equal(result.report.outcome, 'completed');
  assert.equal(result.report.resources, 'released');
  assert.equal(result.report.execution, 'stopped');
  assert.equal(result.verdict, 'consistent');
  assert.equal(result.facts.filter(f => f.kind === 'activation.dispatched').length, 1);
  assert.equal(result.facts.filter(f => f.kind === 'medium.committed').length, 1);
});

test('expressiveness passive board requires a prior read of another author', async () => {
  const result = await runBoard();
  assert.equal(result.report.outcome, 'cancelled');
  assert.equal(result.verdict, 'consistent');
  assert.equal(result.report.resources, 'released');
  assert.equal(result.calls.filter(c => c.op === 'read').length, 4);
  assert.equal(result.calls.filter(c => c.op === 'write').length, 8);
  assert.equal(result.facts.filter(f => f.kind.startsWith('subscription.')).length, 0);
  assert.equal(verifyBoard(result.calls, result.fragments), 4);
  const missing = result.calls.filter(c => c.op !== 'read');
  assert.throws(() => verifyBoard(missing, result.fragments), /prior peer read/);
});
