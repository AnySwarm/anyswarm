import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunClock, SkillPolicy } from '../../../examples/swarm-program/expressiveness/reference/agensh/control.js';

test('replacement admission uses the authorization timestamp and can be retried after the cutoff', () => {
  const clock = new RunClock(100_000, 3_600_000);
  assert.deepEqual(
    [2_699_999, 2_700_000, 2_700_001].map((n) => clock.canAdmit(100_000 + n)),
    [true, false, false],
  );
  const accepted = clock.admit('slot-one', 'first-retirement', 2_799_999);
  assert.equal(clock.mayConnect(accepted!, 2_900_000), true);
  assert.equal(clock.admit('slot-one', 'first-retirement', 2_900_000), accepted);
  assert.equal(clock.admit('slot-one', 'second-retirement', 2_600_000)?.generation, 3);
  assert.equal(clock.admit('slot-two', 'late', 2_800_000), undefined);
});

test('idle reminders require no pending work and a fresh ten-minute interval', () => {
  const policy = new SkillPolicy();
  policy.begin('one', 0, 0);
  policy.begin('busy', 0, 0);
  const state = [
    { account: 'one', inTurn: false, pending: 0, retired: false, idleMs: 600_000 },
    { account: 'busy', inTurn: true, pending: 0, retired: false, idleMs: 600_000 },
  ];
  assert.deepEqual(
    policy.idle(
      599_999,
      state.map((x) => ({ ...x, idleMs: 599_999 })),
    ),
    [],
  );
  assert.deepEqual(policy.idle(600_000, state), ['one']);
  assert.deepEqual(policy.idle(660_000, state), []);
  assert.deepEqual(policy.idle(1_200_000, state), ['one']);
  assert.equal(policy.ended('one', 0, 'end_turn', false, 0), true);
  assert.equal(policy.ended('one', 0, 'end_turn', false, 0), false);
});

test('installed skill names come from the hooks that actually govern interactions', () => {
  const all = new SkillPolicy(),
    disabled = new SkillPolicy({ idleWatchdog: false, publishNudge: false, deadline: false }),
    clock = new RunClock(0, 3600000);
  assert.deepEqual(all.installed(), ['deadline', 'idle_watchdog', 'publish_nudge']);
  assert.deepEqual(disabled.installed(), []);
  const worker = { account: 'peer', inTurn: false, pending: 0, retired: false, idleMs: 600000 };
  assert.deepEqual(all.idle(600000, [worker]), ['peer']);
  assert.deepEqual(disabled.idle(600000, [worker]), []);
  assert.equal(all.ended('peer', 0, 'end_turn', false, 0), true);
  assert.equal(disabled.ended('peer', 0, 'end_turn', false, 0), false);
  assert.equal(all.deadlines(clock, [2700000]).length, 1);
  assert.deepEqual(disabled.deadlines(clock, [2700000]), []);
});
