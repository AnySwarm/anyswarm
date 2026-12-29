import { createHost } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { setImmediate as drain } from 'node:timers/promises';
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
  let member: unknown, activeTurn: unknown;
  const ref = (i: number) => i === 2 ? activeTurn : { ...(activeTurn as object), id: 'later-turn' };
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
    assert.ok([String((activeTurn as {id:string}).id), 'later-turn'].includes(id));
  });
  const invoke = (i: number) =>
    environment.execute(
      { resourceKey: 'r' } as never,
      { command: 'test' },
      {
        start: { type: 'start', self: member, activation: ref(i), prompt: prompts[i - 1] ?? 'ordinary follow-up' } as never,
        input: JSON.stringify({ type: 'start', self: member, activation: ref(i), prompt: prompts[i - 1] ?? 'ordinary follow-up' }),
        signal: new AbortController().signal,
        onLine: async (l) =>
          JSON.parse(l).type === 'call'
            ? JSON.stringify({ type: 'result', id: JSON.parse(l).id, ok: true, value: { value: 1 } })
            : undefined,
      },
    );
  const hold = Promise.withResolvers<void>();
  let handle: Awaited<ReturnType<ReturnType<typeof createHost>['start']>> | undefined;
  try {
    system.generations.set(id.username, id as never);
    system.inboxes.set(id.username, inbox);
    const { program } = system.program();
    handle = await createHost({ attached: system.attached(), profiles: { member: {
      provider: localProvider(), executor: scriptExecutor(async (port, signal) => {
        if (port.cause.kind === 'change') throw Error('Unexpected subscription');
        member = port.self;
        prompts.push(String(port.cause.value));
        if (prompts.length === 1) {
          for (let i = 1; i <= count; i++) inbox.push({ id: String(i), kind: 'post', text: 'post-' + i });
        } else {
          activeTurn = port.activation;
          signal.addEventListener('abort', () => hold.resolve(), { once: true });
          await hold.promise;
        }
      }),
    } } }).start(program, null, {
      maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 4,
      maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 3000, deadlineMs: 5000,
    }, { requestId: 'composition' });
    for (let i = 0; i < 12 && prompts.length < 2; i++) { await drain(); await handle.tick(); }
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
    assert.deepEqual(revoked, [String((activeTurn as {id:string}).id), 'later-turn']);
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
    hold.resolve();
    await handle?.stop({ requestId: 'cleanup' });
    await system.close();
    await rm(directory, { recursive: true, force: true });
  }
}
for (const count of [32, 33])
  test('composed route, group staging and notices preserve recipient and later input ' + count, () =>
    composition(count),
  );
test('group activation admission cannot acknowledge a native startup failure', () => composition(33, true));
