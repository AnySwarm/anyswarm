import { agenshTiming } from '../../../benchmarks/fidelity/candidate/agensh/live.js';
import { teamMaterial, scenario } from '../../../benchmarks/fidelity/live/short.js';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { livePlan } from '../../../benchmarks/fidelity/live-plan.js';
import { windows, type Arm } from '../../../benchmarks/fidelity/live/types.js';

test('both sides of each pair use the registered half hour in the nine serial conditions', async () => {
  const plan = await livePlan([], fileURLToPath(import.meta.url));
  assert.equal(plan.requests, 0);
  assert.equal(plan.maximumSimultaneousExperiments, 1);
  assert.equal(plan.cases.length, 9);
  assert.equal(plan.teamMinutes, 182);
  assert.equal(plan.candidateMinutes, 122);
  for (const row of plan.cases) {
    const arm = (row.mode === 'source-variant' ? 'source-' + row.group : row.group) as Arm;
    assert.equal(row.minutes, windows[arm]);
    if (['L', 'A'].includes(row.group)) assert.equal(row.minutes, 30);
    assert.ok(row.members <= 4);
    assert.equal(row.maxSubmissions, 1);
  }
});

test('the paid Agensh adapter enforces the paired clock before creating a team', () => {
  const traffic = 'model';
  assert.deepEqual(agenshTiming({ traffic, durationMs: windows.A * 60_000 }), {
    duration: 1_800_000,
    seats: 4,
    speed: 1,
  });
  assert.equal(agenshTiming({ traffic }).duration, 1_800_000);
  assert.equal(agenshTiming({ traffic: 'controlled' }).duration, 3_600_000);
  assert.throws(() => agenshTiming({ traffic, durationMs: 3_600_000 }));
  assert.throws(() => agenshTiming({ traffic, clockSpeed: 2 }));
});

test('Teams report values vary privately without changing the shared role prompts', () => {
  const one = teamMaterial('one');
  const two = teamMaterial('two');
  assert.ok(one.every((row, i) => row.expected !== two[i].expected));
  const trial = scenario('T', 'one', 'origin');
  assert.ok(one.every((row) => !JSON.stringify(trial.roles).includes(row.expected)));
});

test('passive Board requests an explicit final response without adding a coordination tool', () => {
  const board = scenario('B', 'private', 'origin');
  const peer = board.roles.peer;
  assert.match(peer.instructions, /nonempty final text answer/);
  assert.deepEqual(
    peer.tools.map((tool) => tool.name),
    ['board_read', 'board_write'],
  );
  assert.equal(board.limits.maxSubscriptions, 0);
  assert.equal(board.program.controller, undefined);
});

test('the compiler briefing identifies every protected input without assigning work', async () => {
  const { compilerReferenceSeed } = await import(
    '../../../examples/swarm-program/expressiveness/reference/compiler/task.js'
  );
  const trial = scenario('G', 'test', 'origin');
  const seed = compilerReferenceSeed();
  for (const path of Object.keys(seed)) {
    assert.ok(trial.roles.peer.instructions.includes(path));
    assert.ok(seed['TEAM.md'].includes(path));
  }
  assert.match(seed['TEAM.md'], /protected path/);
});
