import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgenshSystem } from '../../../examples/swarm-program/expressiveness/reference/agensh/system.js';
import { RunClock } from '../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { EventInbox } from '../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import { routeEnvironment } from '../../../benchmarks/fidelity/candidate/agensh/live.js';
import type { ExecutionEnvironment } from '@anyswarm/core/sessions';

async function composition(count: number, fail = false) {
  const directory = await mkdtemp(join(tmpdir(), 'agensh-compose-'));
  const id = { slot: 'w', username: 'worker1', generation: 1 };
  const clock = new RunClock(0, 2_000_000);
  const system = new AgenshSystem({
    directory,
    brief: 'task',
    slots: ['w'],
    now: () => 6000,
    identities: { current: () => id, config: { gitea: 'test', mattermost: 'test' }, clock } as never,
  });
  const inbox = new EventInbox(':memory:');
  const member = { id: 'member', kind: 'agent', run: 'run', generation: 1 };
  const ref = (i: number) => ({ id: 't' + i, run: 'run', generation: 1, kind: 'activation' });
  const revoked: string[] = [],
    frames: { ids: string[]; ref?: string; activation: string; notice: boolean }[] = [],
    prompts: string[] = [];
  const native: ExecutionEnvironment = {
    execute: async (_lease, _command, io) => {
      if (fail) throw Error('Native startup failed');
      const envelope = JSON.parse(io.input),
        input = envelope.files ? JSON.parse(envelope.input) : envelope;
      const ids = (envelope.files ?? []).flatMap((f: { body: string }) =>
        f.body
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l).id),
      );
      const reply = await io.onLine(
        JSON.stringify({ type: 'call', id: 'call' + frames.length, name: 'board_snapshot', arguments: {} }),
      );
      await io.onLine(
        JSON.stringify({
          type: 'event',
          name: 'agensh.reply.emitted',
          data: { call: 'call' + frames.length },
        }),
      );
      frames.push({
        activation: input.activation.id,
        ids,
        ref: envelope.files?.[0]?.reference,
        notice: reply?.includes('notice-only') ?? false,
      });
      return 'settled';
    },
  } as ExecutionEnvironment;
  const routed: ExecutionEnvironment = {
    ...native,
    execute: async (l, c, io) => {
      const frame = JSON.parse(io.input);
      try {
        return await native.execute(l, c, io);
      } finally {
        revoked.push(frame.activation.id);
      }
    },
  };
  const environment = routeEnvironment(system.environment(routed), (id) => {
    assert.ok(['t2', 't3'].includes(id));
  });
  const invoke = (i: number) =>
    environment.execute(
      { resourceKey: 'r' } as never,
      { command: 'test' },
      {
        input: JSON.stringify({
          type: 'start',
          self: member,
          activation: ref(i),
          prompt: prompts[i - 1] ?? 'ordinary follow-up',
        }),
        signal: new AbortController().signal,
        onLine: async (l) =>
          JSON.parse(l).type === 'call'
            ? JSON.stringify({ type: 'result', id: JSON.parse(l).id, ok: true, value: { value: 1 } })
            : undefined,
      },
    );
  const sentinel = Error('finish fixture');
  const controls = {
    mount: async () => ({}),
    spawn: async () => member,
    bind: async () => {},
    signal: new AbortController().signal,
    snapshot: async () => ({ cursor: 'start' }),
    activate: async (_member: unknown, prompt: string) => ref(prompts.push(prompt)),
    async *watch() {
      for (let i = 1; i <= count; i++) inbox.push({ id: String(i), kind: 'post', text: 'post-' + i });
      yield { kind: 'activation.settled', subject: ref(1), data: { dispatch: 'accepted' } };
      throw sentinel;
    },
  };
  try {
    system.generations.set(id.username, id as never);
    system.inboxes.set(id.username, inbox);
    const { program } = system.program();
    await program.setup(controls as never, null);
    try {
      await program.controller!(controls as never, null);
    } catch (error) {
      if (error !== sentinel) throw error;
    }
    assert.equal(prompts.length, 2);
    assert.equal(
      inbox.states().filter((e) => e.state === 'sent').length,
      0,
      'queue receipt cannot consume group input',
    );
    system.notices.enqueue(id.username, { id: 'notice', kind: 'direct-message', text: 'notice-only' });
    if (fail) {
      await assert.rejects(invoke(2), /startup/);
      assert.equal(inbox.states().filter((e) => e.state === 'sent').length, 0);
      return;
    }
    await invoke(2);
    await invoke(3);
    assert.deepEqual(revoked, ['t2', 't3']);
    assert.deepEqual(frames[0].ids, count === 33 ? Array.from({ length: 33 }, (_, i) => String(i + 1)) : []);
    assert.deepEqual(frames[1].ids, [], 'ordinary turn cannot restage previous group batch');
    assert.equal(frames[0].notice, true);
    assert.equal(system.notices.state(id.username, 'notice'), 'shown');
    assert.equal(inbox.states().filter((e) => e.state === 'sent').length, count);
    assert.deepEqual(
      prompts[1].split('\n').filter((x) => /^post-\d+$/.test(x)),
      Array.from({ length: 32 }, (_, i) => 'post-' + (count - 31 + i)),
    );
  } finally {
    await system.close();
    await rm(directory, { recursive: true, force: true });
  }
}
for (const count of [32, 33])
  test('composed route, group staging and notices preserve recipient and later input ' + count, () =>
    composition(count),
  );
test('group activation admission cannot acknowledge a native startup failure', () => composition(33, true));
