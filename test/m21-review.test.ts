import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHost, type Agent, type Activation } from '@anyswarm/core';
import { localProvider } from '@anyswarm/core/adapters';
import { sessionProfile, type ExecutionEnvironment } from '@anyswarm/core/sessions';
import { AgenshSystem } from '../examples/swarm-program/expressiveness/reference/agensh/system.js';
import { RunClock } from '../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { EventInbox } from '../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import {
  NoticeBroker,
  noticeEnvironment,
} from '../examples/swarm-program/expressiveness/reference/agensh/notices.js';

function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('Review consumer did not advance')), 3000);
    }),
  ]).finally(() => clearTimeout(timer));
}

for (const count of [32, 33])
  test('A05 #416 public consumer: composed native environment with ' + count + ' group posts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm21-review-'));
    const identity = { slot: 'w', username: 'worker1', generation: 1 };
    const system = new AgenshSystem({
      directory,
      brief: 'task',
      slots: ['w'],
      now: () => 6000,
      staggerMs: 0,
      tickMs: 10,
      identities: {
        current: () => identity,
        config: { gitea: 'test', mattermost: 'test' },
        clock: new RunClock(0, 2_000_000),
      } as never,
    });
    const inbox = new EventInbox(':memory:');
    system.generations.set(identity.username, identity as never);
    system.inboxes.set(identity.username, inbox);
    const ready = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    const revoked: string[] = [];
    const frames: Array<{
      agent: string;
      activation: string;
      ids: string[];
      reference?: string;
      notice: boolean;
      laterNotice: boolean;
      prompt: string;
    }> = [];
    let calls = 0;
    const base: ExecutionEnvironment = {
      provider: localProvider(),
      async execute(_lease, _command, io) {
        assert.ok(io.start);
        const envelope = JSON.parse(io.input);
        const frame = envelope.files ? JSON.parse(envelope.input) : envelope;
        assert.equal(frame.self.id, io.start.self.id);
        assert.equal(frame.activation.id, io.start.activation.id);
        const ids: string[] = (envelope.files ?? []).flatMap((file: { body: string }) =>
          file.body
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).id),
        );
        const turn = ++calls;
        try {
          await io.onLine(
            JSON.stringify({
              type: 'session',
              backend: 'controlled',
              sessionId: 'same-private-session',
              resumed: turn > 1,
            }),
          );
          if (turn === 2) {
            assert.equal(inbox.states().filter((row) => row.state === 'sent').length, 0);
            assert.equal(inbox.states().filter((row) => row.state === 'admitted').length, count + 1);
            inbox.push({ id: 'n2', kind: 'dm', text: 'arrived-during-turn' });
            system.notices.enqueue(identity.username, {
              id: 'n2',
              kind: 'direct-message',
              text: 'arrived-during-turn',
            });
          }
          const call = 'reply-' + turn;
          const reply = await io.onLine(
            JSON.stringify({ type: 'call', id: call, name: 'board_snapshot', arguments: {} }),
          );
          assert.equal(JSON.parse(reply!).ok, true);
          await io.onLine(JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call } }));
          frames.push({
            agent: frame.self.id,
            activation: frame.activation.id,
            ids,
            reference: envelope.files?.[0]?.reference,
            notice: !!reply?.includes('notice-only'),
            laterNotice: !!reply?.includes('arrived-during-turn'),
            prompt: frame.prompt,
          });
          if (turn === 1) {
            for (let i = 1; i <= count; i++) inbox.push({ id: String(i), kind: 'post', text: 'post-' + i });
            inbox.push({ id: 'n', kind: 'dm', text: 'notice-only' });
            system.notices.enqueue(identity.username, {
              id: 'n',
              kind: 'direct-message',
              text: 'notice-only',
            });
            await io.onLine(JSON.stringify({ type: 'final', text: 'First useful checkpoint' }));
          } else {
            ready.resolve();
            io.signal.addEventListener('abort', () => hold.resolve(), { once: true });
            await hold.promise;
          }
          return 'settled';
        } finally {
          revoked.push(io.start.activation.id);
        }
      },
      async stop() {
        return 'stopped';
      },
      async readFile() {
        throw Error('Unused');
      },
    };
    const profile = sessionProfile({
      environment: system.environment(base),
      command: { command: 'controlled' },
      settings: {
        backend: 'controlled',
        model: 'local',
        effort: 'medium',
        workspace: 'tools-only',
        baseUrl: 'http://127.0.0.1:1',
        apiKey: 'local-only',
      },
    });
    const { program } = system.program();
    const h = await createHost({ attached: system.attached(), profiles: { member: profile } }).start(
      program,
      null,
      {
        maxMembers: 1,
        maxConcurrent: 1,
        maxQueue: 1,
        maxActivations: 4,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        turnMs: 5000,
        deadlineMs: 10000,
      },
      { requestId: 'review' },
    );
    try {
      await bounded(ready.promise);
      assert.equal(calls, 2);
      assert.equal(frames.length, 2);
      assert.equal(frames[0].agent, frames[1].agent);
      assert.notEqual(frames[0].activation, frames[1].activation);
      assert.equal(system.notices.state(identity.username, 'n'), 'shown');
      assert.equal(frames[1].notice, false);
      assert.equal(frames[1].prompt.includes('notice-only'), true);
      assert.equal(frames[1].prompt.includes('arrived-during-turn'), false);
      assert.equal(frames[1].laterNotice, true);
      assert.equal(system.notices.state(identity.username, 'n2'), 'shown');
      assert.deepEqual(
        frames[1].ids,
        count === 33 ? Array.from({ length: 33 }, (_, i) => String(i + 1)) : [],
      );
      if (count === 33) assert.ok(frames[1].reference && frames[1].prompt.includes(frames[1].reference));
      assert.deepEqual(
        frames[1].prompt.split('\n').filter((line) => /^post-\d+$/.test(line)),
        Array.from({ length: 32 }, (_, i) => 'post-' + (count - 31 + i)),
      );
      assert.equal(inbox.states().filter((row) => row.state === 'sent').length, count + 2);
    } finally {
      await h.stop({ requestId: 'cleanup' });
      assert.deepEqual(
        revoked,
        frames.map((frame) => frame.activation),
      );
      await system.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

test('A04 #416 public environment: expired emission cannot acknowledge its successor lease', async () => {
  let clock = 0,
    active = false,
    deliveries = 0;
  const broker = new NoticeBroker(':memory:', () => clock, 1000);
  const self = { kind: 'agent', id: 'peer', run: 'review', generation: 1 } as Agent;
  const activation = { kind: 'activation', id: 'old', run: 'review', generation: 1 } as Activation;
  try {
    broker.enqueue('p', { kind: 'direct-message', id: 'dm', text: 'message' });
    const env = noticeEnvironment(
      {
        provider: localProvider(),
        async execute(_lease, _command, io) {
          await io.onLine(JSON.stringify({ type: 'call', id: 'old' }));
          clock = 1001;
          active = broker.claim('p')?.notices.length === 1;
          await io.onLine(
            JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call: 'old' } }),
          );
          return 'settled';
        },
        async stop() {
          return 'stopped';
        },
        async readFile() {
          throw Error('Unused');
        },
      },
      broker,
      () => 'p',
      {
        delivered() {
          deliveries++;
        },
      },
    );
    await env.execute(
      { provider: 'local', deployment: 'review', resourceKey: 'peer', generation: 1 },
      { command: 'controlled' },
      {
        input: '{}',
        start: { type: 'start', self, activation } as never,
        signal: new AbortController().signal,
        async onLine(line) {
          if (JSON.parse(line).type === 'call')
            return JSON.stringify({ type: 'result', id: 'old', ok: true, value: 'ok' });
        },
      },
    );
    assert.deepEqual(
      { active, deliveries, state: broker.state('p', 'dm') },
      { active: true, deliveries: 0, state: 'leased' },
    );
  } finally {
    broker.close();
  }
});

test('Agensh prompt reservation excludes only its IDs and a failed bootstrap leaves them pending for a retry', async () => {
  const broker = new NoticeBroker(':memory:');
  const self = { kind: 'agent', id: 'peer', run: 'review', generation: 1 } as Agent;
  const activation = { kind: 'activation', id: 'first', run: 'review', generation: 1 } as Activation;
  let attempts = 0;
  broker.enqueue('p', { id: 'n', kind: 'direct-message', text: 'reserved in prompt' });
  try {
    const env = noticeEnvironment(
      {
        provider: localProvider(),
        async execute(_lease, _command, io) {
          if (++attempts === 1) throw Error('bootstrap failed before client input');
          broker.enqueue('p', { id: 'n2', kind: 'direct-message', text: 'arrived later' });
          const reply = await io.onLine(JSON.stringify({ type: 'call', id: 'read' }));
          assert.equal(reply?.includes('reserved in prompt'), false);
          assert.equal(reply?.includes('arrived later'), true);
          assert.equal(broker.state('p', 'n'), 'pending');
          await io.onLine(
            JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call: 'read' } }),
          );
          return 'settled';
        },
        async stop() {
          return 'stopped';
        },
        async readFile() {
          throw Error('unused');
        },
      },
      broker,
      () => 'p',
      { promptEvents: () => ['n'] },
    );
    const execute = (id: string) =>
      env.execute(
        { provider: 'local', deployment: 'review', resourceKey: 'peer', generation: 1 },
        { command: 'controlled' },
        {
          input: '{}',
          start: { type: 'start', self, activation: { ...activation, id } } as never,
          signal: new AbortController().signal,
          async onLine(line) {
            if (JSON.parse(line).type === 'call')
              return JSON.stringify({ type: 'result', id: 'read', ok: true, value: 'base' });
          },
        },
      );
    await assert.rejects(execute('first'), /bootstrap failed/);
    assert.equal(broker.state('p', 'n'), 'pending');
    await execute('retry');
    assert.equal(broker.state('p', 'n2'), 'shown');
    assert.equal(broker.state('p', 'n'), 'pending');
    assert.deepEqual(
      broker.claim('p')?.notices.map((n) => n.id),
      ['n'],
    );
  } finally {
    broker.close();
  }
});
