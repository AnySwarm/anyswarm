import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localProvider, scriptExecutor } from '../../src/adapters/index.js';
import { createHost, type Program } from '../../src/run/index.js';
import { id, limits as baseLimits } from './crash.js';

test('D09: durable recovery is opt-in and excludes controllers and dynamic delegation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'recover-limits-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const profiles = {
    worker: { provider: localProvider(), executor: scriptExecutor(() => {}), delegable: true },
  };
  const limits = { ...baseLimits, maxMembers: 2, turnMs: 2_000, deadlineMs: 5_000 };
  const options = { profiles, durable: true };
  assert.throws(() => createHost({ ...options, version: 'v1' }), { code: 'INVALID' });
  assert.throws(() => createHost({ ...options, directory }), { code: 'INVALID' });

  let setups = 0;
  const program: Program<null> = {
    name: 'dynamic',
    async setup(env) {
      setups++;
      const issuer = await env.spawn({ name: 'lead', profile: 'worker' }, id('spawn'));
      await env.delegate(
        {
          name: 'assist',
          issuer,
          profile: 'worker',
          maxChildren: 1,
          allowInitialStart: true,
          childGrants: [],
        },
        id('delegate'),
      );
    },
    async controller(env) {
      await env.finish('delegated', id('finish'));
    },
  };
  const durable = createHost({ ...options, directory, version: 'v1' });
  const plan = await durable.plan(program, null, limits);
  assert.equal(plan.ok, false);
  assert.equal((plan.effective as { durable?: boolean }).durable, true);
  assert.deepEqual(plan.unsupported, ['controller']);
  await assert.rejects(durable.start(program, null, limits, id('controller')), { code: 'INVALID' });
  assert.equal(setups, 0);

  // A controller-free setup can still attempt a forbidden operation at runtime.
  const autonomous = { name: program.name, setup: program.setup };
  assert.equal((await durable.plan(autonomous, null, limits)).ok, true);
  const denied = await durable.start(autonomous, null, limits, id('autonomous'));
  const report = await denied.result();
  assert.equal(report.outcome, 'failed');
  assert.deepEqual(report.result, { reason: 'UNSUPPORTED' });
  assert.equal(report.resources, 'released');

  const ordinary = createHost({ profiles, directory });
  assert.equal((await ordinary.plan(program, null, limits)).ok, true);
  const live = await ordinary.start(program, null, limits, id('ordinary'));
  const completed = await live.result();
  assert.equal(completed.outcome, 'completed');
  assert.equal(completed.result, 'delegated');
  assert.equal(setups, 2);
  await assert.rejects(ordinary.recover(live.run, id('recover')), { code: 'UNSUPPORTED' });
});

test('D15: a CLI whose model usage cannot be reconciled is rejected before lease allocation', async t => {
  const { codexExecutor, directoryProvider } = await import('../../src/process/index.js');
  const directory = mkdtempSync(join(tmpdir(), 'recover-codex-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'work');
  const provider = directoryProvider({ root });
  let allocations = 0;
  const allocate = provider.allocate;
  provider.allocate = async (...args) => {
    allocations++;
    return allocate(...args);
  };
  const executor = codexExecutor({ root, binary: process.execPath, medium: 'board', topic: 'out' });
  const host = createHost({ directory, version: 'v1', durable: true, profiles: { worker: { provider, executor } } });
  const handle = await host.start(
    {
      name: 'unsupported',
      async setup(s) {
        await s.spawn({ name: 'one', profile: 'worker' }, id('spawn'));
      },
    },
    null,
    baseLimits,
    id('run'),
  );
  const report = await handle.result();
  assert.equal(report.outcome, 'failed');
  assert.deepEqual(report.result, { reason: 'UNSUPPORTED' });
  assert.equal(allocations, 0);
});
