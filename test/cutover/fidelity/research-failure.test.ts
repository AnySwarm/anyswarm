import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyResearchFailure } from '../../../benchmarks/fidelity/verify/research.js';
import { runFailure } from '../../../benchmarks/fidelity/candidate/research/failure.js';
const input = {
  question: 'Opening?',
  researchers: ['archive-reader', 'directory-reader'],
  views: [
    { view: 'primary', source: 'left' },
    { view: 'secondary', source: 'right' },
  ],
  documents: { left: ['Opened in 1998.'], right: ['Opened in 2001.'] },
  scenario: 'failure',
  requiredSources: ['left', 'right'],
  failSources: ['right'],
};
test('R07 missing source is delivered as uncertain only through actual Lead, citation and finish', async () => {
  const result = await runFailure(input, '');
  const conclusion = result.events.find((x) => x.key === 'conclusion')!.value as any;
  assert.equal(conclusion.status, 'uncertain');
  assert.match(conclusion.answer, /\[uncertain\].*right/);
  assert.deepEqual(conclusion, result.raw.report.result);
  assert.deepEqual(
    result.raw.calls
      .filter((x) => ['submit', 'citation_task', 'audit', 'finish'].includes(x.op))
      .map((x) => x.op),
    ['submit', 'citation_task', 'audit', 'finish'],
  );
});
test('R07 complete evidence is delivered by the same independent audit path', async () => {
  const result = await runFailure({ ...input, failSources: [] }, '');
  assert.equal((result.events[1].value as any).status, 'complete');
  assert.equal(result.raw.report.outcome, 'completed');
});
test('R07 failed investigator is an honest failed run, never degraded success', async () => {
  const result = await runFailure({ ...input, failedInvestigator: 'directory-reader' }, '');
  assert.deepEqual(result.events[1].value, { status: 'failed', delivered: false });
  assert.equal(result.raw.report.outcome, 'failed');
  assert.equal((result.raw.report.result as any).answer, undefined);
  const { verifyResearchFailure } = await import('../../../benchmarks/fidelity/verify/research.js');
  const check = (ok: unknown, key: string) => assert.ok(ok, key);
  const stimulus = { ...input, failedInvestigator: 'directory-reader' };
  verifyResearchFailure(stimulus, result, check);
  const other = result.raw.investigators.find((r) => r.actor !== stimulus.failedInvestigator)!;
  result.raw.investigators.find((r) => r.actor === stimulus.failedInvestigator)!.agentId = other.agentId;
  assert.throws(() => verifyResearchFailure(stimulus, result, check), /researchers/);
});
test('R07 unsupported completeness is rejected in the actual submitted finish', async () => {
  const result = await runFailure({ ...input, unsupportedComplete: true }, '');
  assert.equal(result.raw.report.outcome, 'failed');
  assert.deepEqual(result.raw.calls.find((x) => x.op === 'finish')!.value, {
    status: 'rejected',
    code: 'AUDIT_MISMATCH',
  });
});
test('Research slow observer crosses the watch window and recovers exact settled identities', async () => {
  const result = await runFailure({ ...input, failSources: [] }, '', true);
  assert.ok(result.raw.gaps > 0);
  assert.equal(result.raw.report.outcome, 'completed');
  assert.equal((result.raw.report.result as any).status, 'complete');
  assert.equal(result.raw.report.resources, 'released');
});

test('R07 independent witness rejects a fabricated conclusion or a bypassed citation path', async () => {
  const result = await runFailure(input, '');
  const check = (ok: unknown, key: string) => assert.ok(ok, key);
  verifyResearchFailure(input, result, check);
  const fabricated = structuredClone(result);
  (fabricated.events[1].value as any).status = 'complete';
  assert.throws(
    () => verifyResearchFailure(input, fabricated, check),
    /actualResearchDelivery|acknowledgedResearchGap/,
  );
  const bypassed = structuredClone(result);
  bypassed.raw.calls = bypassed.raw.calls.filter((row) => row.op !== 'citation_task');
  assert.throws(() => verifyResearchFailure(input, bypassed, check), /actualResearchAudit/);
  const rejected = await runFailure({ ...input, unsupportedComplete: true }, '');
  verifyResearchFailure({ ...input, unsupportedComplete: true }, rejected, check);
  const unsupported = structuredClone(rejected);
  unsupported.raw.calls.find((row) => row.op === 'finish')!.value = { status: 'complete' };
  assert.throws(
    () => verifyResearchFailure({ ...input, unsupportedComplete: true }, unsupported, check),
    /unsupportedCompleteness/,
  );
});
