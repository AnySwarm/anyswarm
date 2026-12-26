import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { localProvider, scriptExecutor, type AttachedMedium } from '../../src/adapters/index.js';
import { directoryProvider } from '../../src/process/index.js';
import { createHost, type Agent, type Profile, type RunRef } from '../../src/run/index.js';
import { id, limits, setup, worker } from './crash.js';

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'recover-fences-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function options(directory: string, profile: Profile) {
  return { directory, version: 'v1', durable: true, profiles: { worker: profile } };
}

function crash(dir: string, mount = false): RunRef {
  const args = mount
    ? [fileURLToPath(import.meta.url), '--crash-after-mount', dir]
    : [fileURLToPath(new URL('./crash.js', import.meta.url)), '--crash-fixture', dir, 'consumer'];
  const child = spawnSync(process.execPath, args, { timeout: 15_000, encoding: 'utf8' });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const observed = readFileSync(join(dir, 'observed'), 'utf8').trim().split('\n');
  assert.deepEqual(
    observed.map(row => JSON.parse(row).n),
    [1, 2],
  );
  return JSON.parse(readFileSync(join(dir, 'run'), 'utf8'));
}

function leaseStates(dir: string) {
  const db = new DatabaseSync(join(dir, 'leases', 'leases.sqlite'), { readOnly: true });
  try {
    return db
      .prepare('SELECT state FROM leases')
      .all()
      .map(row => row.state);
  } finally {
    db.close();
  }
}

function probe(): AttachedMedium {
  return {
    manifest: { ping: { topic: 'info', effect: 'read' } },
    capabilities: [],
    async invoke() {
      return { value: null, effect: 'none' };
    },
    async disconnect() {},
  };
}

if (process.argv[2] === '--crash-after-mount') {
  const dir = process.argv[3];
  const provider = directoryProvider({ root: join(dir, 'leases') });
  const host = createHost({ ...options(dir, { provider, executor: worker(dir, true) }), attached: { probe } });
  const handle = await host.start(
    {
      name: 'mount-gap',
      async setup(env) {
        await env.mount('probe', { ownership: 'attached', adapter: 'probe', config: {} }, id('attach'));
        await setup(env, null);
      },
    },
    null,
    limits,
    id('initial'),
  );
  writeFileSync(join(dir, 'run'), JSON.stringify(handle.run));
  await handle.result();
  process.exitCode = 2; // A normal exit means the fixture missed the crash point.
} else {
  test('D10: a cancelled Run keeps ownership until its local writer really stops', async t => {
    const dir = directory(t);
    const entered = Promise.withResolvers<Agent>();
    const gate = Promise.withResolvers<void>();
    const provider = localProvider();
    const executor = scriptExecutor(async port => {
      entered.resolve(port.self);
      await gate.promise; // Intentionally ignore the abort signal.
    });
    const live = await createHost(options(dir, { provider, executor })).start(
      { name: 'live', setup },
      null,
      limits,
      id('live'),
    );
    const agent = await entered.promise;
    let calls = 0;
    const other = createHost(
      options(dir, {
        provider: localProvider(),
        executor: scriptExecutor(() => {
          calls++;
        }),
      }),
    );
    try {
      const stop = await live.stop(id('stop'));
      assert.equal(stop.execution, 'unknown');
      assert.equal(stop.status, 'pending');
      await assert.rejects(other.recover(live.run, id('too-early')), { code: 'CONFLICT' });
      assert.equal((await provider.find(agent, id('find'))).length, 1);
    } finally {
      gate.resolve();
      await setImmediate(); // Let scriptExecutor record settlement before reconcile.
    }
    const final = await live.reconcile(id('drained'));
    assert.equal(final.execution, 'stopped');
    assert.equal(final.resources, 'released');
    assert.deepEqual(await provider.find(agent, id('find')), []);
    const cold = await other.recover(live.run, id('after-drain'));
    assert.equal(cold.kind, 'terminal');
    assert.equal(cold.report.outcome, 'cancelled');
    assert.equal(cold.report.execution, 'stopped');
    assert.equal(cold.report.resources, 'released');
    assert.equal(calls, 0);
  });

  test('D11: a zero-byte Medium store cannot be recreated under a surviving checkpoint', async t => {
    const dir = directory(t);
    const run = crash(dir);
    const media = join(dir, run.id, 'media.sqlite');
    assert.ok(statSync(media).size > 0);
    truncateSync(media, 0);
    let opens = 0;
    const executor = worker(dir, false);
    const open = executor.open;
    executor.open = async (...args) => {
      opens++;
      return open(...args);
    };
    const host = createHost(options(dir, { provider: localProvider(), executor }));
    await assert.rejects(host.recover(run, id('recover')), { code: 'CONFLICT' });
    assert.equal(statSync(media).size, 0);
    assert.equal(opens, 0);
  });

  test('D12: a failed remount cannot erase dispatch charges or strand a physical lease', async t => {
    const dir = directory(t);
    const run = crash(dir, true);
    assert.deepEqual(leaseStates(dir), ['active']);
    const provider = directoryProvider({ root: join(dir, 'leases') });
    let calls = 0;
    const config = options(dir, {
      provider,
      executor: scriptExecutor(() => {
        calls++;
      }),
    });
    let result;
    try {
      result = await createHost(config).recover(run, id('missing'));
    } catch (error) {
      // Preflight may refuse a missing adapter without taking over the Run.
      assert.equal((error as { code?: string }).code, 'UNSUPPORTED');
      assert.deepEqual(leaseStates(dir), ['active']);
      assert.equal(calls, 0);
      // A registered factory can still fail after preflight. Exercise cleanup too.
      const attached = {
        probe(): AttachedMedium {
          throw Error('offline');
        },
      };
      result = await createHost({ ...config, attached }).recover(run, id('offline'));
    }
    assert.equal(result.kind, 'resumed');
    const report = await result.handle.result();
    assert.equal(report.outcome, 'failed');
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    assert.deepEqual(report.unresolved, []);
    assert.deepEqual(leaseStates(dir), ['released']);
    assert.equal((report.usage as { activations: number }).activations, 2);
    assert.equal(calls, 0);
  });
}
