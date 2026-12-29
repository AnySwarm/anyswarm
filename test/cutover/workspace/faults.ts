import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { startSwarm, defineMedium, openRecord } from '@anyswarm/core';
import { prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';
import type { Driver } from './probe.js';

export const faults = ['lost', 'late', 'open', 'bind', 'stop', 'release', 'concurrent'] as const;

export async function verifyFault(driver: Driver, root: string, fault: (typeof faults)[number]) {
  const { environment, inventory } = driver;
  const project = await prepareWorkspace({ kind: 'managed', root });
  const peer = sessionProfile({
    environment,
    workspaces: { project },
    settings: {
      backend: 'pi',
      model: 'unused',
      baseUrl: 'http://localhost',
      apiKey: 'unused',
      effort: 'low',
      workspace: 'writable',
    },
  });
  const base = peer.provider,
    original = peer.executor;
  const issued = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  let uncertain = true,
    allocations = 0,
    searches = 0,
    dispatch = 0,
    operation = '';
  peer.provider = {
    ...base,
    async allocateInWorkspace(...args) {
      allocations++;
      operation = args[1].requestId;
      const lease = await base.allocateInWorkspace!(...args);
      issued.resolve();
      if (fault === 'late') await resume.promise;
      if (fault === 'lost') throw Error('lost reply');
      return lease;
    },
    async find(agent, req) {
      searches++;
      assert.equal(req.requestId, operation);
      const rows = await base.find(agent, req);
      if (uncertain && fault === 'lost' && rows !== 'unknown') return [...rows, ...rows];
      return rows;
    },
    async release(lease, req) {
      if (uncertain && fault === 'release') return 'unknown';
      return base.release(lease, req);
    },
  };
  peer.executor = {
    ...original,
    async open(...args) {
      const session = await original.open(...args);
      if (fault === 'open') throw Error('open reply lost');
      return session;
    },
    async dispatch() {
      dispatch++;
      return 'rejected';
    },
    async stop(...args) {
      if (uncertain && fault === 'stop') return 'unknown';
      return original.stop(...args);
    },
  };
  peer.ceiling = { board: [] };
  const board = defineMedium({
    name: 'board',
    operations: {
      write: { effect: 'write', topic: 'state', description: 'test', inputSchema: { type: 'object' } },
    },
    run: () => ({ value: null, effect: 'none' }),
  });
  const spec = { name: 'one', profile: 'peer', workspace: 'project' };
  const run = await startSwarm(
    { profiles: { peer }, maxCleaning: 1, maxPreparing: 1, timeout: '60s', cleanupMs: 10000 },
    async s => {
      await Promise.all([
        s.spawn({ ...spec, use: fault === 'bind' ? [board] : [] }),
        ...(['late', 'concurrent'].includes(fault) ? [s.spawn({ ...spec, name: 'two' })] : []),
      ]);
    },
  );
  if (fault === 'late') {
    try {
      await Promise.race([issued.promise, run.result().then(() => assert.fail('no allocation'))]);
      await run.stop();
    } finally {
      resume.resolve();
    }
  } else if (['stop', 'release', 'concurrent'].includes(fault)) {
    await run.ready();
    await run.stop();
  }
  const report = await run.result();
  assert.equal(allocations, fault === 'concurrent' ? 2 : 1);
  assert.equal(dispatch, 0);
  if (fault === 'late') assert.equal(searches, 0);
  if (fault === 'bind') assert.equal(report.problem?.stage, 'bind');
  if (['lost', 'late', 'stop', 'release'].includes(fault)) {
    assert.equal(report.resources, 'pending');
    const item = report.inventory!.projects![0];
    assert.equal(item.state, 'pending');
    assert.ok(report.unresolved.includes(item.id));
    assert.ok(item.users.includes(operation));
    assert.equal(openRecord(await run.exportRecord()).report().inventory?.projects?.[0].state, 'pending');
    const competitor = await startSwarm({ profiles: { peer }, timeout: '5s' }, async s => {
      await s.spawn(spec);
    });
    assert.equal((await competitor.result()).outcome, 'failed');
  } else assert.equal(report.resources, 'released');
  uncertain = false;
  let final = await run.reconcile();
  const end = Date.now() + 15000;
  while (final.resources === 'pending' && Date.now() < end) {
    await pause(50);
    final = await run.reconcile();
  }
  assert.equal(final.resources, 'released');
  assert.equal(final.inventory?.projects?.[0].state, 'preserved');
  assert.deepEqual((await run.reconcile()).inventory, final.inventory);
  await inventory(0);
  console.log(
    JSON.stringify({
      fault,
      allocations,
      searches,
      before: report.inventory?.projects,
      after: final.inventory?.projects,
    }),
  );
}
