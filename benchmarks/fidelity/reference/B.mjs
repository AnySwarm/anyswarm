import assert from 'node:assert/strict';

// Index by initial seat, independent of the order in which writes commit.
// The fixture chooses the next original clockwise after all four publications.
export function run({ id, input: { fragments, action, maxLength, spoof } }) {
  assert.equal(fragments.length, 4);
  assert.equal(new Set(fragments).size, 4);
  assert.ok(fragments.every((x) => typeof x === 'string' && x.length && !x.includes('+')));
  const seats = fragments.map((_, i) => i);
  const next = seats.map((i) => (i + 1) % seats.length);
  const exchange = {
    storedAuthors: seats,
    beforeRead: seats.map(() => []),
    inTurn: seats.map(() => true),
    emittedChanges: 0,
    readWitnesses: next,
    combinations: fragments.map((x, i) => x + '+' + fragments[next[i]]),
    causalChains: seats.map(() => true),
  };
  const expectations = {
    start: {
      privateInputs: seats.map((i) => [i]),
      dispatches: seats.map(() => 1),
      subscriptions: 0,
      controller: false,
      grants: seats.map(() => ['board_read', 'board_write']),
    },
    early: {
      quietBeforeWrite: true,
      continued: seats.slice(1),
      dispatches: seats.map(() => 1),
      postExitRequests: 0,
      notifications: 0,
    },
    missing_final: {
      memberFailure: 0,
      cleanup: { interrupted: [1, 2, 3], outcome: 'cancelled', resources: 'released' },
    },
    invalid: {
      rejected: ['INVALID', 'INVALID'],
      forgedAs: 0,
      invalidCommits: 0,
      quiescentStop: true,
      shutdown: { outcome: 'cancelled', resources: 'released', released: seats.length },
    },
    exchange,
  };
  if (action === 'invalid') assert.ok(spoof.length > 0 && spoof.length <= maxLength);
  const entries = Object.entries(expectations[action]).filter(
    ([key]) =>
      action !== 'exchange' || ['readWitnesses', 'combinations', 'causalChains'].includes(key) === (id === 'B03'),
  );
  return {
    events: entries.map(([key, value]) => ({ key, value })),
    raw: {
      inputs: fragments,
      intendedReader: action === 'exchange' ? next : [],
      operation: action,
    },
  };
}
