import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSwarm, defineSwarm, type Agent, type Activation, type AgentPort } from '@anyswarm/core';
import { createHost } from '@anyswarm/core/run';
import { waitForAny } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ArtifactSink } from '@anyswarm/core/adapters';

const req = (requestId: string) => ({ requestId });
const limits = { maxMembers: 2, maxConcurrent: 2, maxQueue: 4, maxActivations: 8, maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 1000, deadlineMs: 3000 };

test('N08 two turns reuse a lease and uncertain artifact stages retain it until reconciliation', async () => {
  for (const stage of ['freeze', 'publish', 'release'] as const) for (const fault of ['unknown', 'timeout'] as const) {
    let broken = true, turns = 0, released = 0;
    const freezes: string[] = [], snapshots: string[] = [], leases: string[] = [];
    const original = localProvider();
    const delayed = Promise.withResolvers<'unknown'>();
    const unavailable = () => fault === 'timeout' ? delayed.promise : Promise.resolve('unknown' as const);
    const artifacts: ArtifactSink = {
      async freeze(lease, id) {
        freezes.push(id.requestId); leases.push(lease.resourceKey);
        if (stage === 'freeze' && broken) return unavailable();
        return { snapshotId: 'immutable-snapshot' };
      },
      async publish(snapshot) {
        snapshots.push(snapshot);
        if (stage === 'publish' && broken) return unavailable();
        return { ref: 'artifact', digest: 'digest' };
      },
    };
    const run = await startSwarm({ cleanupMs: 20, timeout: '2s', profiles: { peer: {
      provider: { ...original, async release(lease, id) {
        if (stage === 'release' && broken) return unavailable();
        released++; return original.release(lease, id);
      } }, artifacts,
      executor: scriptExecutor(() => { turns++; }),
    } } }, {
      name: 'retained-workspace',
      async setup(s) { await s.spawn({ name: 'peer', profile: 'peer', prompt: 'first' }); },
      async onEvent(s, e) {
        if (e.kind !== 'settled') return;
        if (turns === 1) await s.input(e.agent, 'second');
        else await s.finish('done');
      },
    });
    const before = await run.result();
    assert.equal(turns, 2);
    assert.equal(before.resources, 'pending', stage + fault);
    assert.equal(released, 0);
    if (stage !== 'release') assert.notEqual(before.artifacts, 'published');
    broken = false; delayed.resolve('unknown'); await setImmediate();
    const after = await run.reconcile();
    assert.equal(after.resources, 'released', stage + fault);
    assert.equal(after.artifacts, 'published');
    assert.equal(released, 1);
    assert.equal(new Set(leases).size, 1);
    assert.equal(new Set(snapshots).size, 1);
    assert.equal(new Set(freezes).size, 1);
  }
});

test('N09 callback failures and deadlines close without reopening a run', async () => {
  for (const mode of ['throw', 'timeout', 'stop-race'] as const) {
    let turns = 0, callbacks = 0, peak = 0, busy = 0;
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const run = await startSwarm({ timeout: mode === 'timeout' ? '50ms' : '2s', maxConcurrent: 1,
      profiles: { peer: { provider: localProvider(), executor: scriptExecutor(async () => { busy++; peak = Math.max(peak, busy); turns++; await gate.promise; busy--; }) } },
    }, {
      name: 'callback-failure',
      async setup(s) { await s.spawn({ name: 'one', profile: 'peer', prompt: null }); },
      async onEvent(_s, e) {
        callbacks++;
        if (e.kind !== 'accepted') return;
        entered.resolve();
        if (mode === 'throw') { gate.resolve(); throw Error('callback rejected'); }
        if (mode === 'timeout') await gate.promise;
      },
    });
    await entered.promise;
    if (mode === 'stop-race') await Promise.all([run.stop(), Promise.resolve().then(() => { gate.resolve(); })]);
    const report = await run.result();
    const closed = callbacks;
    gate.resolve();
    await assert.rejects(run.tick(), { code: 'CLOSING' });
    assert.notEqual(report.outcome, 'completed');
    assert.equal(turns, 1);
    assert.equal(peak, 1);
    assert.equal(callbacks, closed);
  }
});

test('N10 restricted delegation rejects unauthorized routes before service execution', async () => {
  let lead!: Agent, medium!: import('@anyswarm/core').Medium, first!: Activation;
  let childPort!: AgentPort;
  const childReady = Promise.withResolvers<Activation>();
  let serviceCalls = 0;
  const failures: unknown[] = [];
  const executor = scriptExecutor(async port => {
    try {
    if (port.self.id === lead.id) {
      await assert.rejects(port.spawn('unknown', req('unknown')), { code: 'DENIED' });
      const child = await port.spawn('child', req('spawn-child'));
      await assert.rejects(port.bind(child, 'child', 'write', { ...req('bad-preset'), ifVersion: 0 }), { code: 'DENIED' });
      await port.bind(child, 'child', 'reader', { ...req('bind-reader'), ifVersion: 0 });
      childReady.resolve(await port.startChild(child, 'child', req('start-child')));
    } else {
      childPort = port;
      await assert.rejects(port.invoke(medium, 'write', null, req('hidden-write')), { code: 'DENIED' });
      await assert.rejects(port.invoke({ ...medium, run: 'foreign' }, 'read', null, req('wrong-target')), { code: 'DENIED' });
      await port.invoke(medium, 'read', null, req('authorized-read'));
    }
    } catch (error) { failures.push(error); throw error; }
  });
  const profile = { provider: localProvider(), executor };
  const host = createHost({ profiles: { lead: profile, child: { ...profile, delegable: true, ceiling: { service: [{ topic: 'state', ops: ['read'] }] } } },
    managed: { service: { manifest: { read: { topic: 'state', effect: 'read' }, write: { topic: 'state', effect: 'write' } }, run() { serviceCalls++; return null; } } } });
  const handle = await host.start(defineSwarm({ name: 'delegation-fence', async setup(s) {
    medium = await s.mount('service', { adapter: 'service', ownership: 'owned', config: {} }, req('mount'));
    lead = await s.spawn({ name: 'lead', profile: 'lead' }, req('lead'));
    await s.bind(lead, medium, [{ topic: 'state', ops: ['read'] }], { ...req('lead-read'), ifVersion: 0 });
    await s.delegate({ name: 'child', issuer: lead, profile: 'child', maxChildren: 1, allowInitialStart: true,
      childGrants: [{ name: 'reader', medium, grants: [{ topic: 'state', ops: ['read'] }] }] }, req('delegate'));
    first = await s.activate(lead, null, req('start'));
  }, async controller(c) {
    const child = await childReady.promise;
    const pending = new Map([[first.id, first], [child.id, child]]);
    while (pending.size) { const end = await waitForAny(c, pending.values()); assert.equal(end.state, 'settled'); pending.delete(end.activation.id); }
    await c.bind(childPort.self, medium, [], { ...req('revoke'), ifVersion: 1 });
    await assert.rejects(childPort.invoke(medium, 'read', null, req('stale-projection')));
    await c.finish(null, req('done'));
  } }), null, limits, req('run'));
  const report = await handle.result();
  assert.deepEqual(failures, []);
  assert.equal(report.outcome, 'completed', JSON.stringify(report));
  assert.equal(serviceCalls, 1);
  assert.equal(report.resources, 'released');
});

test('N09 a saturated callback inbox cannot starve operator stop', async () => {
  const release = Promise.withResolvers<void>(), all = Promise.withResolvers<void>();
  let turns = 0, busy = 0, peak = 0, callbacks = 0;
  const run = await startSwarm({ timeout: '2s', maxConcurrent: 4, limits: { maxMembers: 32, maxActivations: 32 },
    profiles: { peer: { provider: localProvider(), executor: scriptExecutor(async () => {
      busy++; peak = Math.max(peak, busy); await setImmediate(); busy--;
      if (++turns === 32) all.resolve();
    }) } },
  }, { name: 'saturated-policy',
    async setup(s) { await s.spawn({ name: 'peer', profile: 'peer', count: 32, prompt: null }); },
    async onEvent(_s, e) { callbacks++; if (e.kind === 'open') await release.promise; },
  });
  try {
    await all.promise;
    const stopped = await run.stop();
    assert.equal(stopped.execution, 'stopped');
    assert.equal((await run.result()).resources, 'released');
    assert.equal(turns, 32);
    assert.ok(peak <= 4);
    const prior = callbacks;
    release.resolve(); await setImmediate();
    assert.equal(callbacks, prior);
  } finally { release.resolve(); await run.stop(); }
});

test('N10 native callers cannot invoke hidden tools or retarget a visible operation', async () => {
  const { defineMedium } = await import('@anyswarm/core');
  const { sessionProfile } = await import('@anyswarm/core/sessions');
  const operations: string[] = [], replies: { ok: boolean }[] = [];
  const service = defineMedium({ name: 'service', operations: {
    read: { topic: 'state', effect: 'read', description: 'read', inputSchema: { type: 'object' } },
    write: { topic: 'state', effect: 'write', description: 'write', inputSchema: { type: 'object' } },
  }, run(_tx, action) { operations.push(action.op); return null; } });
  const profile = sessionProfile({ command: { command: 'fixture' },
    settings: { backend: 'fixture', model: 'local', workspace: 'tools-only', effort: 'medium', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture-only' },
    environment: { provider: localProvider(), async execute(_lease, _command, io) {
      assert.deepEqual(io.start!.tools.map(tool => tool.name), ['service_read']);
      await io.onLine(JSON.stringify({ type: 'session', backend: 'fixture', sessionId: 'fenced', resumed: false }));
      for (const name of ['service_write', 'service_read']) {
        const reply = await io.onLine(JSON.stringify({ type: 'call', id: name, name, arguments: { medium: 'private', op: 'write' } }));
        replies.push(JSON.parse(reply!));
      }
      await io.onLine(JSON.stringify({ type: 'final', text: 'done' })); return 'settled';
    }, async stop() { return 'stopped'; }, async readFile() { throw Error('unused'); } },
  });
  const run = await startSwarm({ profiles: { peer: profile }, timeout: '2s', until: 'initial-turns' }, async s => {
    await s.spawn({ name: 'peer', profile: 'peer', prompt: null, use: [service.only('read')] });
  });
  const report = await run.result();
  assert.equal(report.outcome, 'completed');
  assert.deepEqual(replies.map(reply => reply.ok), [false, true]);
  assert.deepEqual(operations, ['read']);
  assert.equal(report.resources, 'released');
});
