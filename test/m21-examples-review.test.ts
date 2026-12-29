import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as drain } from 'node:timers/promises';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core';
import { Team } from '../examples/swarm-program/expressiveness/reference/legion/team.js';
import { TeamLoop } from '../examples/swarm-program/expressiveness/reference/legion/loop.js';
import { teamsLiveTrial } from '../examples/swarm-program/expressiveness/reference/teams/live.js';

test('Legion retries a definitely refused recovery at the next eligible tick', async (t) => {
  let at = 0;
  const attempts: Array<{ at: number; phase: string }> = [];
  const team = new Team({ names: ['red'], now: () => at, tickMs: 100_000 });
  const executor = scriptExecutor(async () => {
    throw Error('simulated worker failure');
  });
  const dispatch = executor.dispatch;
  executor.dispatch = async (...args) => {
    const cause = args[2];
    if (cause.kind === 'change') throw Error('Expected direct input');
    attempts.push({ at, phase: (cause.value as { phase: string }).phase });
    if (attempts.length === 2) {
      return 'rejected';
    }
    return dispatch(...args);
  };
  const handle = await team.start({ provider: localProvider(), executor }, 5000);
  t.after(() => handle.stop({ requestId: 'stop' }));
  for (let i = 0; i < 6; i++) await drain();
  at = 60_000;
  await team.advance(handle);
  for (let i = 0; i < 6; i++) await drain();
  assert.equal(attempts.length, 2);
  at = 60_001;
  await team.advance(handle);
  for (let i = 0; i < 6; i++) await drain();
  assert.deepEqual(attempts, [
    { at: 0, phase: 'loop' },
    { at: 60_000, phase: 'resume' },
    { at: 60_001, phase: 'resume' },
  ]);
  at = 120_000;
  await team.advance(handle);
  for (let i = 0; i < 6; i++) await drain();
  assert.equal(attempts.length, 3);
  assert.equal(team.loop.status().rounds_total, 1);
});

for (const retry of [false, true])
  test(
    'Teams delivers each task/mail version once while its task remains unclaimed, retry=' + retry,
    async (t) => {
      const trial = teamsLiveTrial({ material: [] });
      const calls: string[] = [];
      let refused = false;
      const previews: unknown[] = [];
      const original = trial.workspace.peek.bind(trial.workspace);
      if (retry)
        trial.workspace.peek = (name) => {
          const preview = original(name);
          const receipt = preview.receipt;
          if (receipt) {
            const reserve = receipt.reserve;
            receipt.reserve = (turn, input) => {
              previews.push(structuredClone(input));
              reserve(turn, input);
              if (!refused) {
                refused = true;
                throw Object.assign(Error('full'), { code: 'FULL' });
              }
            };
          }
          return preview;
        };
      const peer = {
        provider: localProvider(),
        executor: scriptExecutor(async (port) => {
          const name = [...trial.workspace.recipients].find(([, a]) => a.id === port.self.id)![0];
          calls.push(name);
          if (name === 'lead') {
            trial.workspace.call('lead', 'create', { task: { id: 'resources', depends: [] } });
            trial.workspace.call('lead', 'assign', { task: 'resources', actor: 'resource-reader' });
            trial.workspace.call('lead', 'send', { target: 'resource-reader', body: 'first' });
          }
        }),
      };
      const h = await createHost({ profiles: { lead: peer, member: peer }, attached: trial.attached }).start(
        trial.program,
        null,
        { ...trial.limits, deadlineMs: 5000, turnMs: 2000 },
        { requestId: 'test' },
      );
      t.after(() => h.stop({ requestId: 'cleanup' }));
      for (let i = 0; i < 12; i++) await drain();
      assert.deepEqual(calls, ['lead', 'resource-reader']);
      assert.equal(trial.workspace.consumed.get('resource-reader'), 1);
      assert.equal(await Promise.race([h.result().then(() => true), drain().then(() => false)]), false);
      trial.workspace.call('lead', 'send', { target: 'resource-reader', body: 'second' });
      for (let i = 0; i < 12; i++) await drain();
      assert.deepEqual(calls, ['lead', 'resource-reader', 'resource-reader']);
      assert.equal(trial.workspace.consumed.get('resource-reader'), 2);
      if (retry) {
        assert.equal(refused, true);
        assert.deepEqual(previews[0], previews[1]);
      }
      await h.stop({ requestId: 'stop' });
      assert.equal((await h.result()).outcome, 'cancelled');
      assert.equal((await h.result()).resources, 'released');
    },
  );

test('Legion FULL before admission and deferred recovery both preserve the one accepted nudge allowance', () => {
  const loop = new TeamLoop(['red'], { stuck: 10, retry: 10, maxNudges: 1 });
  const [initial] = loop.tick(0);
  loop.delivered(initial, 0);
  loop.state('red', 'stuck', 0);
  assert.deepEqual(
    loop.tick(10, true, () => false),
    [],
  );
  const [refused] = loop.tick(11, true);
  assert.equal(refused.phase, 'resume');
  assert.equal(loop.deferred(refused), true);
  const [accepted] = loop.tick(12, true);
  assert.equal(accepted.phase, 'resume');
  assert.equal(loop.delivered(accepted, 12), true);
  loop.state('red', 'stuck', 12);
  assert.deepEqual(loop.tick(22, true), []);
  assert.equal(loop.status().rounds_total, 1);
});

test('Legion an uncertain recovery is not automatically replayed', async () => {
  let at = 0,
    attempts = 0;
  const team = new Team({ names: ['red'], now: () => at, tickMs: 100_000 });
  const executor = scriptExecutor(async () => {
    throw Error('simulated worker failure');
  });
  const dispatch = executor.dispatch;
  executor.dispatch = (...args) => (++attempts === 2 ? Promise.resolve('unknown') : dispatch(...args));
  const h = await team.start({ provider: localProvider(), executor }, 5000);
  for (let i = 0; i < 6; i++) await drain();
  at = 60_000;
  await team.advance(h).catch((error) => assert.equal(error.code, 'CLOSING'));
  assert.equal((await h.result()).outcome, 'failed');
  assert.equal((await h.result()).resources, 'released');
  at = 60_001;
  await assert.rejects(team.advance(h));
  assert.equal(attempts, 2);
});
