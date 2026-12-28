import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResearchWorkspace } from '../../../examples/swarm-program/expressiveness/reference/research/workspace.js';

function workspace() {
  const result = new ResearchWorkspace({
    question: 'Opening date?',
    documents: { archive: ['Opened in 1998.'], directory: ['Opened in 2001.'] },
  });
  result.authorize('worker', 'lead');
  return result;
}
const claims = [{ text: 'Opened in 1998', citation: { source: 'directory', paragraph: 0 } }];
test('malformed commands and unavailable independent evidence reject without mutating research state', () => {
  const state = workspace();
  for (const [op, input] of [
    ['unknown', {}],
    ['plan', null],
    ['plan', []],
    ['plan', { views: [{ view: 'x', source: 'archive', unsupported: () => 1 }] }],
    ['plan', {}],
    ['plan', { views: [null] }],
    ['plan', { views: [{ view: 'x', source: 1 }] }],
    ['assign', { child: 'worker', document: 'archive', objective: {} }],
    ['submit', { claims: [] }],
    ['submit', { claims: [{ text: 'x', citation: null }] }],
    ['source', { source: [] }],
    ['evidence', { sources: ['archive'], authority: 'directory' }],
    ['publish', { source: null }],
    ['finish', { answer: {} }],
  ] as [string, unknown][]) {
    assert.equal(state.call('lead', op, input).status, 'rejected', op);
    assert.deepEqual(state.plan, []);
    assert.deepEqual(state.allocations, {});
    assert.equal(state.report, undefined);
    assert.equal(state.audited, undefined);
    assert.equal(state.final, undefined);
  }
});
test('independent audit must cover the actual lead draft and preserve citation correction', () => {
  const state = workspace();
  assert.equal(state.call('citation', 'audit', { claims }).status, 'rejected');
  state.call('lead', 'submit', { claims });
  for (const replaced of [
    [],
    [{ text: 'Opened in 2001', citation: claims[0].citation }],
    [...claims, ...claims],
    [{ ...claims[0], citation: { source: 'archive', paragraph: 0 } }],
  ]) {
    assert.equal(state.call('citation', 'audit', { claims: replaced }).status, 'rejected');
    assert.equal(state.audited, undefined);
  }
  const audit = state.call('citation', 'audit', { claims });
  assert.equal(audit.citationAudit[0].status, 'corrected');
  assert.deepEqual(audit.citationAudit[0].final, { source: 'archive', paragraph: 0 });
  state.call('lead', 'submit', { claims: [{ text: 'Unseen evidence', citation: claims[0].citation }] });
  assert.equal(state.audited, undefined);
  assert.equal(state.call('lead', 'finish', { answer: 'Guess' }).status, 'rejected');
  state.call('citation', 'audit', { claims: state.report });
  assert.equal(state.call('lead', 'finish', { answer: 'Guess' }).status, 'rejected');
});

test('citation support cannot be vacuous or recovered from unavailable sources', () => {
  const state = new ResearchWorkspace({
    question: 'Opening date?',
    documents: { archive: ['Opened in 1998.'], directory: ['Opened in 2001.'] },
    unavailableSources: ['archive'],
  });
  const draft = [...claims, { text: 'the in', citation: { source: 'directory', paragraph: 0 } }];
  state.call('lead', 'submit', { claims: draft });
  const task = state.call('citation', 'citation_task', {});
  task.claims.length = 0;
  assert.equal(state.report?.length, 2, 'read replies must not expose mutable report state');
  const audit = state.call('citation', 'audit', { claims: draft });
  assert.deepEqual(
    audit.citationAudit.map((row: { status: string }) => row.status),
    ['unverified', 'unverified'],
  );
  assert.equal(state.call('lead', 'finish', { answer: 'Unsupported guess' }).status, 'rejected');
});

test('delivery cannot replace audited claims or drop unverified labels', () => {
  const state = workspace();
  const draft = [...claims, { text: 'Opened in 2020', citation: { source: 'archive', paragraph: 0 } }];
  state.call('lead', 'submit', { claims: draft });
  state.call('citation', 'audit', { claims: draft });
  assert.equal(
    state.call('lead', 'finish', { answer: 'Opened in 2020. Definitely verified.' }).status,
    'rejected',
  );
  assert.equal(state.final, undefined);
  assert.deepEqual(state.call('lead', 'finish', {}), { status: 'complete' });
  const delivered = state.final as unknown as { answer: string; audit: { finalReport: unknown[] } };
  assert.equal(
    delivered.answer,
    '[corrected] "Opened in 1998" [source="archive", paragraph=0]\n[unverified] "Opened in 2020" [source="archive", paragraph=0]',
  );
  assert.deepEqual(delivered.audit.finalReport, state.audited?.finalReport);
  assert.deepEqual(state.call('lead', 'finish', { answer: delivered.answer }), { status: 'complete' });
});

test('a spawn receipt is an invalid recipient and cannot reserve work', () => {
  const state = workspace();
  const receipt = { agent: { id: 'worker' }, status: 'committed' };
  for (const child of [receipt, JSON.stringify(receipt)]) {
    const result = state.call('lead', 'assign', { child, document: 'archive' });
    assert.equal(result.code, 'INVALID_RECIPIENT');
    assert.equal(Object.keys(state.allocations).length, 0);
  }
});

test('missing required evidence cannot be delivered as complete and an acknowledged gap remains explicit', () => {
  const state = new ResearchWorkspace({
    question: 'Opening?',
    documents: { archive: ['Opened in 1998.'], directory: ['Opened in 2001.'] },
    requiredSources: ['archive', 'directory'],
  });
  state.authorize('worker', 'lead');
  state.call('lead', 'assign', { child: 'worker', document: 'archive' });
  state.call('worker', 'publish', { source: 'archive', finding: 'Opened in 1998.' });
  const draft = [{ text: 'Opened in 1998', citation: { source: 'archive', paragraph: 0 } }];
  state.call('lead', 'submit', { claims: draft });
  state.call('citation', 'audit', { claims: draft });
  assert.equal(state.call('lead', 'finish', {}).code, 'MISSING_EVIDENCE');
  assert.equal(state.final, undefined);
  state.call('lead', 'submit', { claims: draft, missingSources: ['directory'] });
  state.call('citation', 'audit', { claims: draft });
  assert.equal(
    state.call('lead', 'finish', { answer: 'All required source perspectives were checked.' }).code,
    'AUDIT_MISMATCH',
  );
  assert.equal(state.final, undefined);
  assert.equal(state.call('lead', 'finish', {}).status, 'complete');
  assert.match((state.final as unknown as { answer: string }).answer, /\[uncertain\].*directory/);
});
