import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localProvider } from '../../src/adapters/index.js';
import { directoryProvider } from '../../src/process/index.js';
import { createHost } from '../../src/run/index.js';
import { endpoint, id, limits } from './fixture.js';

test('G18: a durable Host refuses a volatile gateway before allocation, even with a fenced workspace', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = await endpoint(t);
  const pool = upstream.pool({ timeoutMs: 500 });
  let allocations = 0;
  let activations = 0;
  const executor = pool.executor(async (_port, model) => {
    activations++;
    await model.request('writer', { input: 'must not send' }, id('intent'));
  });
  assert.equal(executor.processLocal, undefined);
  assert.equal(executor.nonRecoverable, true);
  const providers = [localProvider(), directoryProvider({ root: join(directory, 'leases') })];
  for (const [index, provider] of providers.entries()) {
    const allocate = provider.allocate.bind(provider);
    provider.allocate = async (...args) => {
      allocations++;
      return allocate(...args);
    };
    const options = { directory, durable: true, version: 'v1', profiles: { worker: { provider, executor } } };
    const run = await createHost(options).start({
      name: 'non-recoverable',
      async setup(s) {
        const agent = await s.spawn({ name: 'writer', profile: 'worker' }, id('spawn'));
        await s.activate(agent, null, id('start'));
      },
    }, null, { ...limits, deadlineMs: 3000 }, id('run-' + index));
    const report = await run.result();
    assert.equal(report.outcome, 'failed');
    assert.deepEqual(report.result, { reason: 'UNSUPPORTED' });
    assert.equal(report.resources, 'released');
    const cold = await createHost(options).recover(run.run, id('review'));
    assert.equal(cold.kind, 'terminal');
    assert.equal(cold.report.outcome, 'failed');
  }
  assert.equal(allocations, 0);
  assert.equal(activations, 0);
  assert.equal(pool.view.snapshot().operations, 0);
  assert.equal(upstream.calls.length, 0);
});
