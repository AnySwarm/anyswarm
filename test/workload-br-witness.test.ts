import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = pathToFileURL(resolve('benchmarks/workload/br-witness.mjs')).href;
const { board, research } = await import(modulePath);
const agent = (name: string) => ({ run: 'r', id: name, generation: 1 });
function trace() {
  const native: any[] = [];
  const add = (who: string, fields: object) =>
    native.push({
      agent: agent(who),
      activation: { id: 't-' + who },
      seq: native.length + 1,
      at: native.length * 10,
      ...fields,
    });
  const call = (who: string, name: string, args: any, value: any) => {
    const id = 'c-' + native.length;
    add(who, { type: 'call', id, name, arguments: structuredClone(args) });
    add(who, { type: 'result', id, ok: true, operationId: value.operationId, value: structuredClone(value) });
  };
  return { native, add, call };
}
function boardFixture() {
  const t = trace();
  t.add('one', { type: 'input', prompt: 'PRIVATE_A' });
  t.add('two', { type: 'input', prompt: 'PRIVATE_B' });
  const a = { author: 'one', generation: 1, operationId: 'opA', text: 'PRIVATE_A' },
    b = { author: 'two', generation: 1, operationId: 'opB', text: 'PRIVATE_B' };
  t.call('one', 'board_write', { text: a.text }, a);
  t.call('two', 'board_write', { text: b.text }, b);
  for (const [who, combo] of [
    ['one', 'PRIVATE_A+PRIVATE_B'],
    ['two', 'PRIVATE_B+PRIVATE_A'],
  ]) {
    t.call(who, 'board_read', {}, [a, b]);
    t.call(
      who,
      'board_write',
      { text: combo },
      { author: who, generation: 1, operationId: who, text: combo },
    );
  }
  return { 'delivery.json': {}, 'native.jsonl': t.native };
}
test('Board verifies exact same-turn peer-read concatenation and preserves incomplete-team outcomes', () => {
  const input = boardFixture();
  assert.equal(board(input).status, 'PASS');
  assert.equal(board(input).verifiedCombinations, 2);
  assert.doesNotMatch(JSON.stringify(board(input)), /PRIVATE_[AB]|one|two|t-one/);
  const missing = structuredClone(input);
  missing['native.jsonl'] = missing['native.jsonl'].filter(
    (x) => x.name !== 'board_read' && !(x.type === 'result' && Array.isArray(x.value)),
  );
  assert.equal(board(missing).status, 'FAIL');
  const wrongRead = structuredClone(input);
  wrongRead['native.jsonl'][7].value[1].operationId = 'different';
  assert.equal(board(wrongRead).status, 'FAIL');
  const stale = structuredClone(input);
  stale['native.jsonl'][7].activation.id = 'another';
  assert.notEqual(board(stale).status, 'PASS');
  const partial = structuredClone(input);
  partial['native.jsonl'] = partial['native.jsonl'].slice(0, -2);
  assert.equal(board(partial).status, 'INCONCLUSIVE');
  assert.equal(board({}).status, 'INCONCLUSIVE');
});
function researchFixture() {
  const t = trace();
  t.add('reader', { type: 'input', prompt: JSON.stringify({ actor: 'reader' }) });
  t.call('lead', 'research_assign', { child: 'reader', document: 'source' }, { status: 'assigned' });
  t.call(
    'reader',
    'research_source',
    { source: 'source' },
    { source: 'source', paragraphs: ['PRIVATE_PARAGRAPH'] },
  );
  const claims = [{ text: 'PRIVATE_CLAIM', citation: { source: 'source', paragraph: 0 } }];
  t.call('lead', 'research_submit', { claims }, { status: 'pending', claims });
  const audit = {
    finalReport: [
      { claim: 'PRIVATE_CLAIM', status: 'supported', citation: { source: 'source', paragraph: 0 } },
    ],
  };
  t.call('auditor', 'research_audit', { claims }, audit);
  t.call('lead', 'research_finish', {}, { status: 'complete' });
  return {
    'native.jsonl': t.native,
    'delivery.json': { state: { final: { audit, answer: '[supported] "PRIVATE_CLAIM"' } } },
  };
}
test('Research binds independent audit to submitted and final versions and leaves unrecorded queueing unknown', () => {
  const input = researchFixture();
  assert.equal(research(input).status, 'PASS');
  assert.equal(research(input).assignedSourceReads, 1);
  assert.equal(research(input).concurrentDemand, 'COVERAGE_GAP');
  assert.equal(research(input).serializationCause, 'INCONCLUSIVE');
  assert.doesNotMatch(JSON.stringify(research(input)), /PRIVATE_PARAGRAPH|PRIVATE_CLAIM|t-reader/);
  const stale = structuredClone(input);
  stale['native.jsonl'].find((x) => x.name === 'research_audit').arguments.claims[0].text = 'different';
  assert.equal(research(stale).status, 'FAIL');
  const same = structuredClone(input);
  for (const x of same['native.jsonl'].filter((x) => x.agent.id === 'auditor')) {
    x.agent = agent('lead');
    x.activation.id = 't-lead';
  }
  assert.equal(research(same).status, 'FAIL');
  const missing = structuredClone(input);
  missing['native.jsonl'] = missing['native.jsonl'].slice(0, -2);
  assert.equal(research(missing).status, 'INCONCLUSIVE');
  assert.equal(research({}).status, 'INCONCLUSIVE');
});
