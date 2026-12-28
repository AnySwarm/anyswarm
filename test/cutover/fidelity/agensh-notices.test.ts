import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NoticeBroker } from '../../../examples/swarm-program/expressiveness/reference/agensh/notices.js';
test('notice delivery is leased, not acknowledged by preparing a tool result', async () => {
  const work = await mkdtemp(join(tmpdir(), 'agensh-notices-'));
  let now = 0;
  const broker = new NoticeBroker(join(work, 'notices.sqlite'), () => now, 1000);
  try {
    broker.enqueue('peer', { id: 'e1', kind: 'direct-message', text: 'peer evidence' });
    broker.enqueue('peer', { id: 'group1', kind: 'group', text: 'ordinary group backlog' });
    broker.enqueue('peer', { id: 'g1', kind: 'board-gist', text: 'public gist', gist: 1 });
    const lease = broker.claim('peer');
    assert.deepEqual(
      lease?.notices.map((n) => n.id),
      ['e1', 'g1'],
    );
    assert.deepEqual(broker.shown('peer'), []);
    assert.equal(broker.claim('peer'), undefined);
    now = 1001;
    const again = broker.claim('peer')!;
    assert.deepEqual(
      again.notices.map((n) => n.id),
      ['e1', 'g1'],
    );
    assert.equal(broker.confirm('peer', lease!.token), false);
    assert.equal(broker.confirm('peer', again.token), true);
    assert.deepEqual(broker.shown('peer'), [1]);
    assert.equal(broker.state('peer', 'group1'), 'pending');
  } finally {
    broker.close();
    await rm(work, { recursive: true, force: true });
  }
});

test('Session result observation happens before reply emission and cannot itself acknowledge a notice', async () => {
  const { createHost } = await import('@anyswarm/core/run');
  const { localProvider } = await import('@anyswarm/core/adapters');
  const { sessionProfile } = await import('@anyswarm/core/sessions');
  const { noticeEnvironment } = await import(
    '../../../examples/swarm-program/expressiveness/reference/agensh/notices.js'
  );
  const work = await mkdtemp(join(tmpdir(), 'agensh-emission-')),
    broker = new NoticeBroker(join(work, 'notices.sqlite')),
    order: string[] = [];
  broker.enqueue('reader', { id: 'gist', kind: 'board-gist', text: 'peer evidence', gist: 1 });
  const base: import('@anyswarm/core/sessions').ExecutionEnvironment = {
    provider: localProvider(),
    async execute(lease, _command, io) {
      await io.onLine(
        JSON.stringify({ type: 'session', backend: 'controlled', sessionId: lease.resourceKey, resumed: false }),
      );
      const reply = await io.onLine(
        JSON.stringify({ type: 'call', id: 'read-call', name: 'read', arguments: {} }),
      );
      order.push('native-received');
      assert.deepEqual(broker.shown('reader'), []);
      assert.match(reply!, /peer evidence/);
      await io.onLine(
        JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call: 'read-call' } }),
      );
      assert.deepEqual(broker.shown('reader'), [1]);
      await io.onLine(JSON.stringify({ type: 'final', text: 'done' }));
      return 'settled';
    },
    async stop() {
      return 'stopped';
    },
    async readFile() {
      throw Error('No file');
    },
  };
  const environment = noticeEnvironment(base, broker, () => 'reader', {
    async prepared() {
      order.push('prepared');
      assert.deepEqual(broker.shown('reader'), []);
    },
    delivered() {
      order.push('emitted');
    },
  });
  const profile = sessionProfile({
    environment,
    command: { command: 'controlled' },
    settings: {
      backend: 'controlled',
      model: 'local',
      effort: 'medium',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'local-only',
      workspace: 'tools-only',
    },
    tools: [
      {
        name: 'read',
        description: 'read',
        inputSchema: { type: 'object' },
        target: { medium: 'context', topic: 'state', op: 'read' },
      },
    ],
    observe(event) {
      if (event.type === 'result') {
        order.push('observed-result');
        assert.deepEqual(broker.shown('reader'), []);
      }
    },
  });
  const host = createHost({
    profiles: { reader: profile },
    managed: {
      context: {
        manifest: { read: { topic: 'state', effect: 'read' } },
        run() {
          return 'base';
        },
      },
    },
  });
  try {
    const handle = await host.start(
      {
        name: 'emission-order',
        async setup(s) {
          const medium = await s.mount(
            'context',
            { adapter: 'context', ownership: 'owned', config: {} },
            { requestId: 'mount' },
          );
          const member = await s.spawn({ name: 'reader', profile: 'reader' }, { requestId: 'member' });
          await s.bind(member, medium, [{ topic: 'state', ops: ['read'] }], { requestId: 'grant', ifVersion: 0 });
          await s.activate(member, 'Read context', { requestId: 'start' });
        },
        async controller(c) {
          const snap = await c.snapshot();
          for await (const event of c.watch(c.run, { after: snap.cursor, signal: c.signal })) {
            if (event.kind === 'activation.failed') throw Error('Controlled transport failed');
            if (event.kind === 'activation.settled') return c.finish(null, { requestId: 'finish' });
          }
        },
      },
      null,
      {
        maxMembers: 1,
        maxConcurrent: 1,
        maxQueue: 1,
        maxSubscriptions: 0,
        maxActivations: 1,
        maxRedeliveries: 0,
        deadlineMs: 5000,
        turnMs: 2000,
      },
      { requestId: 'run' },
    );
    const report = await handle.result();
    assert.equal(report.resources, 'released');
    assert.deepEqual(order, ['observed-result', 'prepared', 'native-received', 'emitted']);
  } finally {
    broker.close();
    await rm(work, { recursive: true, force: true });
  }
});
