import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = pathToFileURL(resolve('benchmarks/workload/ts-witness.mjs')).href;
const { teams, scale } = await import(modulePath);

const member = (id: string) => ({ run: 'r', id, generation: 1 });
function teamsFixture() {
  const rows: any[] = [];
  const push = (actor: string, extra: object) =>
    rows.push({
      agent: member(actor),
      activation: { id: 'turn-' + actor },
      seq: rows.length + 1,
      at: rows.length * 10,
      ...extra,
    });
  push('reader', { type: 'input', prompt: JSON.stringify({ actor: 'reader' }) });
  push('writer', { type: 'input', prompt: JSON.stringify({ actor: 'writer' }) });
  push('reader', { type: 'call', id: 'brief', name: 'team_brief', arguments: { task: 'source' } });
  push('reader', {
    type: 'result',
    id: 'brief',
    ok: true,
    value: { task: 'source', material: [{ field: 'PRIVATE_FIELD', expected: 'PRIVATE_EXPECTED' }] },
  });
  push('reader', {
    type: 'call',
    id: 'send',
    name: 'team_send',
    arguments: { target: 'writer', body: 'PRIVATE_FIELD=PRIVATE_EXPECTED' },
  });
  push('reader', { type: 'result', id: 'send', ok: true, value: { status: 'sent' } });
  push('writer', {
    type: 'input',
    prompt: JSON.stringify({
      actor: 'writer',
      messages: [{ from: 'reader', body: 'PRIVATE_FIELD=PRIVATE_EXPECTED' }],
    }),
  });
  push('writer', {
    type: 'call',
    id: 'complete',
    name: 'team_complete',
    arguments: { task: 'report', result: { source: 'PRIVATE_FIELD=PRIVATE_EXPECTED' } },
  });
  push('writer', { type: 'result', id: 'complete', ok: true, value: { status: 'completed' } });
  return {
    'native.jsonl': rows,
    'contract.json': [{ field: 'PRIVATE_FIELD', expected: 'PRIVATE_EXPECTED' }],
    'tests.json': [{ status: 0, passed: true }],
    'delivery.json': {
      run: { files: [{ content: 'PRIVATE_FIELD=PRIVATE_EXPECTED' }] },
      state: {
        tasks: [
          { id: 'source', owner: 'reader', status: 'completed', depends: [] },
          { id: 'report', owner: 'writer', status: 'completed', depends: ['source'] },
        ],
        delivered: { artifact: { source: 'PRIVATE_FIELD=PRIVATE_EXPECTED' } },
      },
    },
  };
}
test('Teams corroborates a different predecessor owner, first direct exposure and exact frozen version without publishing content', () => {
  const input = teamsFixture();
  const result = teams(input);
  assert.equal(result.status, 'PASS');
  assert.equal(result.uniqueDirectFields, 1);
  assert.equal(result.handoffs[0].sendToObservedMs, 20);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIELD|PRIVATE_EXPECTED|turn-writer|writer|reader/);
  const wrongOwner = structuredClone(input);
  wrongOwner['delivery.json'].state.tasks[0].owner = 'writer';
  assert.equal(teams(wrongOwner).status, 'INCONCLUSIVE');
  const wrongVersion = structuredClone(input);
  wrongVersion['delivery.json'].run.files[0].content = 'other';
  assert.equal(teams(wrongVersion).status, 'FAIL');
  const unproven = structuredClone(input);
  unproven['native.jsonl'] = unproven['native.jsonl'].filter((x) => x.id !== 'brief');
  assert.equal(teams(unproven).uniqueDirectFields, 0);
  const removed = structuredClone(input);
  removed['native.jsonl'] = removed['native.jsonl'].filter((x) => !['send'].includes(x.id));
  assert.equal(teams(removed).status, 'INCONCLUSIVE');
  const early = structuredClone(input);
  early['native.jsonl'][1].prompt = JSON.stringify({
    actor: 'writer',
    tasks: [{ result: 'PRIVATE_FIELD=PRIVATE_EXPECTED' }],
  });
  assert.equal(teams(early).uniqueDirectFields, 0);
  assert.equal(teams(early).sourceAmbiguousFields, 1);
  assert.equal(teams({}).status, 'INCONCLUSIVE');
});
function scaleFixture() {
  const rows: any[] = [];
  const push = (actor: string, extra: object) =>
    rows.push({
      agent: member(actor),
      activation: { id: 'turn-' + actor },
      seq: rows.length + 1,
      at: rows.length * 10,
      ...extra,
    });
  const initial = {
    address: 'm0',
    author: 'red',
    subtask: 'source',
    artifact: 'PRIVATE_CONTENT',
    rationale: '',
    references: [],
  };
  const next = {
    address: 'm1',
    author: 'blue',
    subtask: 'use',
    artifact: 'PRIVATE_CONTENT',
    rationale: 'm0: independent source',
    references: ['m0'],
  };
  push('a', {
    type: 'call',
    id: 'c1',
    name: 'knowledge_publish_message',
    arguments: structuredClone(initial),
  });
  push('a', { type: 'result', id: 'c1', ok: true, value: { status: 'ok', address: 'm0' } });
  push('b', { type: 'call', id: 'c1', name: 'knowledge_search_datastore', arguments: { query: 'source' } });
  push('b', {
    type: 'result',
    id: 'c1',
    ok: true,
    value: { status: 'ok', messages: [structuredClone(initial)] },
  });
  push('b', { type: 'call', id: 'c2', name: 'knowledge_visit_messages', arguments: { addresses: ['m0'] } });
  push('b', {
    type: 'result',
    id: 'c2',
    ok: true,
    value: { status: 'ok', messages: [structuredClone(initial)] },
  });
  push('b', { type: 'call', id: 'c3', name: 'knowledge_publish_message', arguments: structuredClone(next) });
  push('b', { type: 'result', id: 'c3', ok: true, value: { status: 'ok', address: 'm1' } });
  return {
    'native.jsonl': rows,
    'delivery.json': {
      state: {
        messages: [initial, next],
        actions: { red: 1, blue: 3 },
        trace: Array.from({ length: 4 }, () => ({})),
      },
    },
  };
}
test('ScaleMAS links actual peer visits and references, catches altered evidence and keeps absent evidence unknown', () => {
  const input = scaleFixture();
  assert.equal(scale(input).status, 'PASS');
  assert.equal(scale(input).visitedAndCitedPairs, 1);
  assert.equal(scale(input).consumption, 4);
  assert.doesNotMatch(JSON.stringify(scale(input)), /PRIVATE_CONTENT|turn-/);
  const noVisit = structuredClone(input);
  noVisit['native.jsonl'][5].value.messages = [];
  assert.equal(scale(noVisit).status, 'FAIL');
  const self = structuredClone(input);
  self['delivery.json'].state.messages[1].author = 'red';
  assert.equal(scale(self).status, 'FAIL');
  const count = structuredClone(input);
  count['delivery.json'].state.actions.blue = 2;
  assert.equal(scale(count).status, 'FAIL');
  const source = structuredClone(input);
  source['delivery.json'].state.messages[0].artifact = 'changed';
  assert.equal(scale(source).status, 'FAIL');
  assert.equal(scale({}).status, 'INCONCLUSIVE');
});
