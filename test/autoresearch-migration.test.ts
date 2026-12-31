import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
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

test('offline verifier rejects missing, mismatched, and substituted receipts', async () => {
  const result = await runMigration();
  const outputDir = mkdtempSync(join(tmpdir(), 'anyswarm-autoresearch-verify-test-'));
  const recordPath = join(outputDir, 'record.json');
  const evidencePath = join(outputDir, 'evidence.json');
  writeFileSync(recordPath, result.recordBytes);
  const resultData = result.report.result as { changeId?: string };
  const base = {
    schema: 1,
    runId: result.report.runId,
    resultChangeId: resultData.changeId ?? null,
    calls: result.calls,
    resultCall: result.resultCall,
    candidates: result.historical.candidates,
    counterexample: result.historical.inputs[0],
    rule: 'select candidate with greatest stored train; counterexample is warning; final null remains unknown',
    recordPath,
    recordSha256: createHash('sha256').update(result.recordBytes).digest('hex'),
  };
  const verifier = resolve('examples/swarm-program/autoresearch-migration/offline-verify.mjs');
  const run = (evidence: typeof base) => {
    writeFileSync(evidencePath, JSON.stringify(evidence));
    return spawnSync(process.execPath, [verifier, evidencePath, recordPath], { encoding: 'utf8' });
  };
  assert.equal(run(base).status, 0);
  assert.notEqual(run({ ...base, runId: '' }).status, 0);
  assert.notEqual(run({ ...base, runId: 'run-from-another-record' }).status, 0);
  assert.notEqual(run({ ...base, calls: base.calls.slice(1) }).status, 0);
  assert.notEqual(run({ ...base, calls: [...base.calls, base.calls[0]] }).status, 0);
  const substituted = structuredClone(base);
  substituted.calls[0] = { ...substituted.calls[0], operationId: substituted.calls[1].operationId };
  assert.notEqual(run(substituted).status, 0);
  const missingVersion = structuredClone(base);
  delete missingVersion.calls[0].version;
  assert.notEqual(run(missingVersion).status, 0);
  const wrongResult = structuredClone(base);
  wrongResult.resultChangeId = 'change-from-another-run';
  assert.notEqual(run(wrongResult).status, 0);
  const wrongAppend = structuredClone(base);
  wrongAppend.resultCall = { ...wrongAppend.resultCall, changeId: 'change-from-another-run' };
  assert.notEqual(run(wrongAppend).status, 0);
  assert.ok(readFileSync(recordPath).length > 0);
});
