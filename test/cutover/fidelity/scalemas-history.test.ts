import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rewriteHistory,
  type HistoryState,
} from '../../../examples/swarm-program/expressiveness/reference/scalemas/history.js';
const turns = (length: number) =>
  Array.from({ length }, (_, index) => ({
    action: { name: 'search_datastore', arguments: { query: 'turn-' + index } },
    result: { type: 'result' as const, id: String(index), ok: true as const, value: { status: 'ok' } },
  }));
test('ScaleMAS rewrites older seven with prior summary and retains newest three verbatim', async () => {
  const state: HistoryState = { summary: 'previous evidence', turns: turns(9), rewrites: 0 };
  let calls = 0;
  const summarize = async (prompt: string) => {
    calls++;
    assert.deepEqual(JSON.parse(prompt), { previousSummary: 'previous evidence', turns: turns(10).slice(0, 7) });
    return 'model-written evidence summary';
  };
  assert.equal(await rewriteHistory(state, summarize), false);
  assert.equal(calls, 0);
  state.turns = turns(10);
  assert.equal(await rewriteHistory(state, summarize), true);
  assert.equal(calls, 1);
  assert.deepEqual(state, { summary: 'model-written evidence summary', turns: turns(10).slice(-3), rewrites: 1 });
});
test('ScaleMAS over-limit and empty model summaries fail without replacing working history', async () => {
  for (const summary of [' ', Array(1025).fill('x').join(' ')]) {
    const state: HistoryState = { summary: 'prior', turns: turns(10), rewrites: 1 };
    const before = structuredClone(state);
    await assert.rejects(
      rewriteHistory(state, async () => summary),
      /SUMMARY_LIMIT/,
    );
    assert.deepEqual(state, before);
  }
  const state: HistoryState = { summary: '', turns: turns(10), rewrites: 0 };
  await rewriteHistory(state, async () => Array(1024).fill('x').join(' '));
  assert.equal(state.turns.length, 3);
});

test('ScaleMAS final answer requires explicit source reasoning without mutating the datastore', async () => {
  const { ScaleMASStore } = await import(
    '../../../examples/swarm-program/expressiveness/reference/scalemas/store.js'
  );
  const store = new ScaleMASStore({
    members: ['peer'],
    resources: [{ address: 'resource:one', text: 'Date 1998.' }],
  });
  const answer = {
    subtask: 'Date',
    artifact: '1998',
    rationale: 'resource:one: supplies the date',
    references: ['resource:one'],
  };
  assert.equal(store.final(answer).status, 'submitted');
  assert.equal(store.final({ ...answer, rationale: 'resource:one' }).code, 'MISSING_RATIONALE');
  assert.equal(
    store.final({ ...answer, rationale: 'resource:oneMore: supplies the date' }).code,
    'MISSING_RATIONALE',
  );
  assert.equal(store.final({ ...answer, references: ['missing'] }).code, 'INVALID_REFERENCE');
  assert.equal(store.final({ ...answer, artifact: '' }).code, 'INVALID_INPUT');
  assert.deepEqual(store.observe('counts'), { messages: 0, actions: { peer: 0 }, steps: 0 });
});
