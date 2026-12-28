import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ScaleMASStore,
  rankMessages,
} from '../../../examples/swarm-program/expressiveness/reference/scalemas/store.js';

const message = {
  subtask: 'Audit dates',
  artifact: 'Opening in 1998.',
  rationale: 'Original observation.',
  references: [],
};
test('ScaleMAS publication is append only and invalid references have no partial effect', () => {
  const store = new ScaleMASStore({ members: ['a', 'b'], resources: [] });
  assert.deepEqual(store.call('a', 'publish_message', message), { status: 'ok', address: 'm0' });
  const invalid = store.call('b', 'publish_message', {
    ...message,
    references: ['m0', 'm9'],
    rationale: 'm0: confirms date; m9: corroborates date',
  });
  assert.deepEqual(invalid, { status: 'rejected', code: 'INVALID_REFERENCE', reference: 'm9' });
  assert.deepEqual(store.observe('weights'), [0]);
  assert.equal(store.call('b', 'publish_message', { ...message, address: 'm0' }).address, 'm1');
});
test('ScaleMAS group steps and additive ranking follow the public worked examples', () => {
  const store = new ScaleMASStore({ members: ['a'], resources: [] });
  store.call('a', 'publish_message', message);
  for (let i = 0; i < 2; i++)
    store.call('a', 'publish_message', {
      ...message,
      rationale: 'm0: corroborates date',
      references: ['m0', 'm0'],
    });
  assert.equal(store.observe('weights')[0], 0.51);
  store.step();
  assert.equal(store.observe('weights')[0], 0.4998);
  assert.deepEqual(
    rankMessages([10, 6, 0], [0, 0.51, 0.9], ['m0', 'm1', 'm2']).map((x) => x.address),
    ['m1', 'm0'],
  );
});

test('ScaleMAS rationale names an exact address, rather than a longer address prefix', () => {
  const store = new ScaleMASStore({ members: ['a'], resources: [] });
  store.call('a', 'publish_message', message);
  assert.deepEqual(
    store.call('a', 'publish_message', { ...message, references: ['m0'], rationale: 'm00: supplied the date' }),
    { status: 'rejected', code: 'MISSING_RATIONALE', reference: 'm0' },
  );
  assert.equal(
    store.call('a', 'publish_message', {
      ...message,
      references: ['m0'],
      rationale: 'The date is supported by m0.',
    }).status,
    'ok',
  );
});

test('ScaleMAS source reads share the tool action allowance with datastore reads', () => {
  const store = new ScaleMASStore({
    members: ['a'],
    resources: [{ address: 'resource:one', text: 'An original record.' }],
    initialActions: { a: 249 },
  });
  assert.deepEqual(store.call('a', 'inspect_resource', { address: 'resource:one' }), {
    address: 'resource:one',
    text: 'An original record.',
  });
  assert.deepEqual(store.call('a', 'search_datastore', { query: 'record' }), {
    status: 'rejected',
    code: 'LIMIT',
  });
  assert.deepEqual(store.observe('counts'), { messages: 0, actions: { a: 250 }, steps: 0 });
});

test('ScaleMAS an evidence seal detects changed source bytes and lost predecessor messages', async () => {
  const { sealEvidence, verifyEvidence } = await import(
    '../../../examples/swarm-program/expressiveness/reference/scalemas/evidence.js'
  );
  const store = new ScaleMASStore({
    members: ['a'],
    resources: [{ address: 'resource:one', text: 'Version one.' }],
  });
  store.call('a', 'publish_message', {
    ...message,
    references: ['resource:one'],
    rationale: 'resource:one: gives the observation',
  });
  const seal = sealEvidence(['m0'], store.messages, store.resources);
  assert.deepEqual(verifyEvidence(seal, store.messages, store.resources), {
    checked: 2,
    missing: [],
    changed: [],
  });
  assert.deepEqual(verifyEvidence(seal, store.messages, new Map([['resource:one', 'Version two.']])), {
    checked: 2,
    missing: [],
    changed: ['resource:one'],
  });
  assert.deepEqual(verifyEvidence(seal, [], store.resources), { checked: 2, missing: ['m0'], changed: [] });
});
