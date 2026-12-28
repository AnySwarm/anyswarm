import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TeamLoop } from '../../../examples/swarm-program/expressiveness/reference/legion/loop.js';
import { noticeLifecycle } from '../../../benchmarks/fidelity/candidate/legion-notices.js';
import { Team } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import type { Agent, Activation, Handle, Setup, Controller, Fact } from '@anyswarm/core/build';
const names = ['agent-001', 'agent-002', 'agent-003', 'agent-004'];
const target = names[1];
const started = () => {
  const l = new TeamLoop(names);
  for (const c of l.tick(0)) {
    l.delivered(c, 0);
    l.complete(c);
  }
  return l;
};
const mention = (l: TeamLoop, id: number, at: number) =>
  l.notice(target, { kind: 'mention', message: id, thread: id, from: names[0] }, at);
for (const refusal of [false, true])
  test('ordinary delivery drains a debounce wake, including refused first admission ' + refusal, () => {
    const l = started();
    mention(l, 1, 1199000);
    assert.deepEqual(l.tick(1199000), []);
    if (refusal)
      assert.equal(
        l.tick(1200000, false, (c) => c.agent !== target).some((c) => c.agent === target),
        false,
      );
    const [regular] = l.tick(refusal ? 1200500 : 1200000).filter((c) => c.agent === target);
    assert.equal(regular.reason, 'every 20m');
    assert.deepEqual(regular.messages, [1]);
    l.delivered(regular, regular.at);
    l.complete(regular);
    assert.deepEqual(
      l.tick(1205000).filter((c) => c.agent === target),
      [],
    );
    assert.equal(l.status().agents[target].wakes, 0);
  });
test('rolling notices drop the oldest while wake IDs survive their independent queue', () => {
  const l = started();
  for (let i = 1; i <= 101; i++)
    l.notice(target, { kind: 'channel', message: i, thread: i, from: names[0] }, i * 5000);
  const c = l.tick(1200000).find((c) => c.agent === target)!;
  assert.deepEqual(
    c.messages,
    Array.from({ length: 100 }, (_, i) => i + 2),
  );
});
test('executor refusal restores pending wake notices, original cadence and allowance', () => {
  const l = started();
  const regular = l.tick(1200000).find((c) => c.agent === target)!;
  l.delivered(regular, 1200000);
  l.complete(regular);
  mention(l, 2, 1206000);
  assert.deepEqual(l.tick(1207999), []);
  const [wake] = l.tick(1208000).filter((c) => c.agent === target);
  assert.deepEqual(wake.messages, [2]);
  assert.equal(l.deferred(wake), true);
  assert.equal(l.status().agents[target].wakes, 0);
  mention(l, 3, 1211000);
  const [retry] = l.tick(1213000).filter((c) => c.agent === target);
  assert.deepEqual(retry.messages, [2, 3]);
  assert.equal(retry.round, 2);
  l.delivered(retry, retry.at);
  l.complete(retry);
  assert.equal(l.status().agents[target].wakes, 1);
});
test('new notices arriving after admission survive accepted old delivery', () => {
  const l = started();
  mention(l, 1, 100000);
  const [wake] = l.tick(102000).filter((c) => c.agent === target);
  mention(l, 2, 103000);
  l.delivered(wake, 104000);
  l.complete(wake);
  const [next] = l.tick(122000).filter((c) => c.agent === target);
  assert.deepEqual(next.messages, [2]);
});

test('a pending wake keeps its identity even after the ordinary notice window overflows', () => {
  const l = started();
  mention(l, 1, 0);
  for (let i = 2; i <= 102; i++)
    l.notice(target, { kind: 'channel', message: i, thread: i, from: names[0] }, i * 5000);
  const [wake] = l.tick(1200000).filter((c) => c.agent === target);
  assert.deepEqual(wake.messages, [1, ...Array.from({ length: 100 }, (_, i) => i + 3)]);
});

test('a queued turn cannot be retried until definite refusal or accepted settlement', () => {
  const l = started();
  mention(l, 1, 100000);
  const [wake] = l.tick(102000).filter((c) => c.agent === target);
  mention(l, 2, 103000);
  assert.deepEqual(
    l.tick(200000).filter((c) => c.agent === target),
    [],
  );
  assert.equal(l.complete(wake), false);
  l.deferred(wake);
  assert.equal(l.delivered(wake, 200001), false);
  const [retry] = l.tick(200002).filter((c) => c.agent === target);
  assert.deepEqual(retry.messages, [1, 2]);
  assert.equal(l.status().agents[target].rounds, 1);
});

test('installed L11 stimulus preserves the original local refusal contract', () => {
  const sample = noticeLifecycle({
    id: 'L11',
    vector: 'retainedRefusal',
    input: {},
    work: '',
    seed: 'test',
    variant: 'default',
  });
  const retry = sample.events.find((e) => e.key === 'retry')!.value;
  assert.deepEqual(retry, { at: 1213000, round: 2, reason: 'wake: message_board.mention', messages: [2, 3] });
  assert.equal(sample.events.find((e) => e.key === 'wakes')!.value, 1);
});

test('a notice arriving behind a provisionally reserved last wake survives refusal', () => {
  const l = new TeamLoop(names, { maxWakes: 1 });
  for (const c of l.tick(0)) {
    l.delivered(c, 0);
    l.complete(c);
  }
  mention(l, 1, 100000);
  const [reserved] = l.tick(102000).filter((c) => c.agent === target);
  mention(l, 2, 103000);
  l.deferred(reserved);
  const [retry] = l.tick(105000).filter((c) => c.agent === target);
  assert.deepEqual(retry.messages, [1, 2]);
  l.delivered(retry, 105000);
  l.complete(retry);
  assert.equal(l.status().agents[target].wakes, 1);
});

const preparedTeam = async (facts: Fact[] = []) => {
  let at = 0;
  const team = new Team({ names: ['red'], now: () => at });
  const agent = { kind: 'agent', id: 'red', run: 'run', generation: 1 } as Agent;
  const turn = { kind: 'activation', id: 'turn', run: 'run', generation: 1 } as Activation;
  await team.program.setup(
    {
      mount: async () => ({}),
      spawn: async () => agent,
      bind: async () => ({}),
      snapshot: async () => ({ cursor: 'zero' }),
      activate: async () => turn,
    } as unknown as Setup,
    null,
  );
  await team.program.controller!(
    {
      signal: new AbortController().signal,
      run: { id: 'run' },
      async *watch() {
        yield* facts;
      },
      finish: async () => {},
    } as unknown as Controller,
    null,
  );
  return {
    team,
    agent,
    turn,
    setTime: (n: number) => {
      at = n;
    },
  };
};

test('ambiguous input refusal blocks future advancement instead of redelivering', async () => {
  const accepted = {
    kind: 'activation.accepted',
    subject: { kind: 'activation', id: 'turn', run: 'run', generation: 1 },
    data: { dispatch: 'accepted' },
  } as unknown as Fact;
  const settled = { ...accepted, kind: 'activation.settled' } as Fact;
  const { team, setTime } = await preparedTeam([accepted, settled]);
  setTime(1200000);
  let attempts = 0;
  const handle = {
    input: async () => {
      attempts++;
      throw Object.assign(Error('UNKNOWN'), { code: 'UNKNOWN' });
    },
  } as unknown as Handle;
  await assert.rejects(team.advance(handle), /UNKNOWN/);
  setTime(2400000);
  await assert.rejects(team.advance(handle), /Unconfirmed/);
  assert.equal(attempts, 1);
});

test('settled status without acceptance cannot free the tracked command', async () => {
  const { team } = await preparedTeam([
    {
      kind: 'activation.settled',
      subject: { kind: 'activation', id: 'turn', run: 'run', generation: 1 },
      data: { dispatch: 'unknown' },
    } as unknown as Fact,
  ]);
  await assert.rejects(team.advance({} as Handle), /Unconfirmed/);
  await assert.rejects(team.advance({} as Handle), /Unconfirmed/);
});

test('a repeated unsent message ID rearms debounce without duplicating the notice', () => {
  const l = started();
  mention(l, 1, 100000);
  const [wake] = l.tick(102000).filter((c) => c.agent === target);
  l.deferred(wake);
  mention(l, 1, 122000);
  assert.deepEqual(
    l.tick(122000).filter((c) => c.agent === target),
    [],
  );
  const [retry] = l.tick(124000).filter((c) => c.agent === target);
  assert.deepEqual(retry.messages, [1]);
});

for (const rejected of [0, 1])
  test('batch refusal refunds only the unsubmitted suffix after recipient ' + rejected, async () => {
    let at = 0;
    const roster = ['red', 'green', 'blue'];
    const team = new Team({ names: roster, now: () => at });
    const turns: Activation[] = [];
    await team.program.setup(
      {
        mount: async () => ({}),
        bind: async () => ({}),
        snapshot: async () => ({ cursor: 'zero' }),
        spawn: async (spec: { name: string }) => ({
          kind: 'agent',
          id: spec.name,
          run: 'run',
          generation: 1,
        }),
        activate: async (agent: Agent) => {
          const t = { kind: 'activation', id: agent.id + '-first', run: 'run', generation: 1 } as Activation;
          turns.push(t);
          return t;
        },
      } as unknown as Setup,
      null,
    );
    await team.program.controller!(
      {
        signal: new AbortController().signal,
        run: { id: 'run' },
        async *watch() {
          for (const turn of turns)
            for (const kind of ['activation.accepted', 'activation.settled'])
              yield { kind, subject: turn, data: { dispatch: 'accepted' } };
        },
        finish: async () => {},
      } as unknown as Controller,
      null,
    );
    at = 1200000;
    let failed = false;
    const attempts: string[] = [];
    const handle = {
      input: async (agent: Agent) => {
        attempts.push(agent.id);
        if (!failed && agent.id === roster[rejected]) {
          failed = true;
          throw Object.assign(Error('FULL'), { code: 'FULL' });
        }
        return { kind: 'activation', id: agent.id + '-next', run: 'run', generation: 1 };
      },
    } as unknown as Handle;
    await assert.rejects(team.advance(handle), /FULL/);
    at++;
    await team.advance(handle);
    assert.deepEqual(attempts, [...roster.slice(0, rejected + 1), ...roster.slice(rejected)]);
  });

test('an accepted last wake cannot spend its allowance twice when another mention arrives in flight', () => {
  const loop = new TeamLoop(names, { maxWakes: 1 });
  for (const command of loop.tick(0)) {
    loop.delivered(command, 0);
    loop.complete(command);
  }
  mention(loop, 1, 100000);
  const [reserved] = loop.tick(102000);
  mention(loop, 2, 103000);
  loop.delivered(reserved, 104000);
  loop.complete(reserved);
  assert.deepEqual(loop.tick(130000), []);
  assert.equal(loop.status().agents[target].wakes, 1);
  const next = loop.tick(1302000).find((c) => c.agent === target)!;
  assert.equal(next.reason, 'every 20m');
  assert.deepEqual(next.messages, [2]);
});
