import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as drain } from 'node:timers/promises';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { Team } from '../examples/swarm-program/expressiveness/reference/legion/team.js';
import { request } from '../examples/swarm-program/expressiveness/common.js';

test('Legion uses serial Host ticks and accepted turns for ordinary cadence', async (t) => {
  let at = 0;
  const received: Array<{ at: number; round: number }> = [];
  const team = new Team({ names: ['red'], now: () => at });
  const handle = await team.start({ provider: localProvider(), executor: scriptExecutor(async (port) => {
    if (port.cause.kind === 'change') throw Error('Unexpected change');
    const input = port.cause.value as { round: number };
    received.push({ at, round: input.round });
  }) }, 5000);
  t.after(() => handle.stop(request('cleanup')));
  assert.equal(typeof handle.tick, 'function');
  for (let i = 0; i < 5; i++) { await drain(); await team.advance(handle); }
  assert.deepEqual(received, [{ at: 0, round: 1 }]);
  at = 60_000;
  await team.advance(handle);
  at = 1_199_999;
  await team.advance(handle);
  assert.equal(received.length, 1);
  at = 1_200_000;
  for (let i = 0; i < 5; i++) { await team.advance(handle); await drain(); }
  assert.deepEqual(received, [{ at: 0, round: 1 }, { at: 1_200_000, round: 2 }]);
});

for (const rejected of [0, 1])
  test('Legion definite refusal preserves due recipient ' + rejected + ' and its later peers', async (t) => {
    let at = 0;
    const roster = ['red', 'green', 'blue'];
    const team = new Team({ names: roster, now: () => at });
    let refused = false;
    const attempts: string[] = [];
    const received: string[] = [];
    const executor = scriptExecutor(async (port) => { received.push(team.name(port.self.id)); });
    const dispatch = executor.dispatch;
    executor.dispatch = async (...args) => {
      const name = team.name(args[1].id);
      attempts.push(name);
      if (!refused && name === roster[rejected]) { refused = true; return 'rejected'; }
      return dispatch(...args);
    };
    const handle = await team.start({ provider: localProvider(), executor }, 5000);
    t.after(() => handle.stop(request('cleanup')));
    for (let i = 0; i < 6; i++) await drain();
    assert.equal(received.length, 2);
    at = 1;
    for (let i = 0; i < 6; i++) { await team.advance(handle); await drain(); }
    assert.deepEqual(attempts, [...roster, roster[rejected]]);
    assert.deepEqual([...received].sort(), [...roster].sort());
    assert.equal(team.loop.status().rounds_total, 3);
  });

test('Legion unknown executor admission fails without retrying the uncertain turn', async () => {
  let at = 0, attempts = 0;
  const team = new Team({ names: ['red'], now: () => at });
  const executor = scriptExecutor(async () => { throw Error('Unknown dispatch must not execute'); });
  executor.dispatch = async () => { attempts++; return 'unknown'; };
  const handle = await team.start({ provider: localProvider(), executor }, 5000);
  const report = await handle.result();
  assert.equal(report.outcome, 'failed');
  assert.equal(attempts, 1);
  at = 2_400_000;
  await assert.rejects(team.advance(handle));
  assert.equal(attempts, 1);
});
