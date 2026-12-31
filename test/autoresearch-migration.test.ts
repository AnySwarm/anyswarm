import test from 'node:test';
import assert from 'node:assert/strict';
import { runMigration, selectByStoredTrain } from '../examples/swarm-program/autoresearch-migration/index.js';

test('deterministic AutoResearch migration fixture shares, selects, and verifies a Record', async () => {
  const result = await runMigration();
  assert.equal(result.report.outcome, 'completed');
  assert.equal(result.verdict.verdict, 'consistent');
  const kinds = result.history.map(fact => fact.kind);
  assert.ok(kinds.includes('medium.committed'));
  assert.equal(result.historical.candidates[1].final, null);
  assert.equal(result.historical.inputs[0].status, 'local historical output');
  const selection = result.calls.find(call => call.op === 'select');
  assert.ok(selection?.operationId && selection.changeId);
  assert.equal(selection?.officialFinalAtSelection, null);
  assert.equal(selectByStoredTrain([
    { id: 'renamed-a', basedOn: 'x', train: 2, final: null, finalStatus: 'not run' },
    { id: 'renamed-b', basedOn: 'y', train: 3, final: null, finalStatus: 'not run' },
  ]).id, 'renamed-b');
});
