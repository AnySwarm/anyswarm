// Each invocation runs one isolated configuration. There are no network/native/model clients.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, writeFile, cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sdk, now, req, sha, disk, limits, options } from './common.mjs';
const execute = promisify(execFile);
const arg = options(process.argv.slice(2));
const config = JSON.parse(arg.config);
const loadStarted = now();
const api = await sdk(arg.package);
const loadMs = now() - loadStarted;
const root = resolve(arg.directory);
await mkdir(root, { recursive: true, mode: 0o700 });
let serial = 0;
const request = prefix => req(prefix + '-' + serial++);
const git = async (cwd, ...args) => (await execute('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, timeout: 30000, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' } })).stdout.trim();
async function checkedRecord(handle) {
  const start = now(), before = process.memoryUsage();
  const bytes = await handle.exportRecord();
  const elapsedMs = now() - start, after = process.memoryUsage();
  const reader = api.openRecord(bytes), facts = [...reader.history()];
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.unresolved, []);
  await writeFile(join(root, 'record.json'), bytes);
  return { report, verification: reader.verify(), export: { elapsedMs, bytes: bytes.length, sha256: sha(bytes), before, after, processPeakRssKiB: process.resourceUsage().maxRSS }, facts: facts.length, source: JSON.parse(new TextDecoder().decode(bytes)).source };
}
async function workspace() {
  const workspaceRoot = join(root, 'workspaces'), published = join(root, 'published');
  await mkdir(workspaceRoot); await mkdir(published);
  const repository = join(root, 'seed');
  let revision = null;
  if (config.kind === 'git') {
    await mkdir(repository);
    await git(repository, 'init', '--initial-branch=main');
    await writeFile(join(repository, 'input.txt'), 'm21-fixed-workspace-input-v1\n');
    await git(repository, 'add', '.');
    await git(repository, '-c', 'user.name=M21', '-c', 'user.email=m21@example.invalid', 'commit', '-m', 'fixed', '--date=2000-01-01T00:00:00Z');
    // Both commit timestamps and payload are fixed across every configuration.
    revision = await git(repository, 'rev-parse', 'HEAD');
  }
  const active = new Map(), snapshots = new Map(), paths = new Map(), trace = [];
  async function timed(stage, id, fn) {
    const start = now(); const result = await fn(); trace.push({ stage, id, elapsedMs: now() - start }); return result;
  }
  const provider = {
    processLocal: true, capabilities: [],
    async allocate(agent) {
      return timed('prepare', agent.id, async () => {
        const path = join(workspaceRoot, agent.id);
        if (config.kind === 'git') {
          await git(root, 'clone', '--no-hardlinks', repository, path);
          assert.equal(await git(path, 'rev-parse', 'HEAD'), revision);
          assert.equal(await readFile(join(path, 'input.txt'), 'utf8'), 'm21-fixed-workspace-input-v1\n');
        } else await mkdir(path);
        const lease = { provider: 'm21-local', deployment: agent.run, resourceKey: agent.id, generation: agent.generation };
        active.set(agent.id, lease); paths.set(agent.id, path); return lease;
      });
    },
    async find(agent) { return active.has(agent.id) ? [active.get(agent.id)] : []; },
    async release(lease) {
      return timed('release', lease.resourceKey, async () => {
        assert.ok(snapshots.has(lease.resourceKey), 'must publish before releasing');
        await rm(paths.get(lease.resourceKey), { recursive: true }); active.delete(lease.resourceKey); return 'released';
      });
    },
  };
  const delegate = api.scriptExecutor(async port => {
    const path = paths.get(port.self.id);
    await writeFile(join(path, 'result.txt'), 'fixed-result\n');
  });
  const executor = { ...delegate, async stop(agent, request) { return timed('stop', agent.id, () => delegate.stop(agent, request)); } };
  const artifacts = {
    async freeze(lease) { return timed('freeze', lease.resourceKey, async () => ({ snapshotId: lease.resourceKey })); },
    async publish(id) {
      return timed('publish', id, async () => {
        const dest = join(published, id); await cp(paths.get(id), dest, { recursive: true });
        assert.equal(await readFile(join(dest, 'result.txt'), 'utf8'), 'fixed-result\n');
        snapshots.set(id, dest); return { ref: 'm21:' + id, digest: sha('fixed-result\n') };
      });
    },
  };
  const members = [], turns = [], checkpoints = [];
  const host = api.createHost({ profiles: { peer: { provider, executor, artifacts } } });
  async function settled(env, activation) {
    for (;;) {
      const snap = await env.snapshot(activation);
      if (snap.state?.state === 'settled') return;
      if (['failed', 'unknown', 'cancelled'].includes(snap.state?.state)) throw Error('Unexpected activation status');
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  const program = {
    name: 'm21-workspace-cost',
    async setup(env) {
      for (let i = 0; i < config.members; i++) members.push(await env.spawn({ name: 'peer-' + i, profile: 'peer' }, request('spawn')));
    },
    async controller(env) {
      for (let round = 0; round < 2; round++) {
        const wave = await Promise.all(members.map(a => env.activate(a, null, request('turn')))); turns.push(...wave);
        await Promise.all(wave.map(x => settled(env, x)));
        checkpoints.push(await disk(workspaceRoot));
        if (config.lifecycle === 'churn' && round === 0) {
          for (let i = 0; i < members.length; i++) {
            const receipt = await env.stop(members[i], request('retire')); assert.equal(receipt.status, 'confirmed');
            members[i] = await env.spawn({ name: 'replacement-' + i, profile: 'peer' }, request('replace'));
          }
        }
      }
      await env.finish(null, request('finish'));
    },
  };
  const start = now(); const handle = await host.start(program, null, limits(config.members), request('run'));
  await handle.result(); const elapsedMs = now() - start;
  const record = await checkedRecord(handle);
  assert.equal(turns.length, 2 * config.members);
  assert.equal(active.size, 0);
  const residual = await readdir(workspaceRoot); assert.equal(residual.length, 0);
  assert.equal(snapshots.size, config.members * (config.lifecycle === 'churn' ? 2 : 1));
  return { elapsedMs, trace, checkpoints, publishedDisk: await disk(published), residualCount: residual.length, revision, independent: { turns: turns.length, allocations: snapshots.size, contentsChecked: true, released: active.size === 0 }, record };
}
async function observation() {
  const ready = Promise.withResolvers(), proceed = Promise.withResolvers();
  const unrelated = [], delivery = [], timings = [], observed = [], watchErrors = [];
  let reads = 0, medium;
  const host = api.createHost({
    window: 1024,
    managed: { fixture: { manifest: { read: { effect: 'read', topic: 'state' } }, run(_tx, action) { assert.equal(action.op, 'read'); reads++; return 17; } } },
    profiles: { peer: { provider: api.localProvider(), executor: api.scriptExecutor(() => {}) } },
  });
  const program = {
    name: 'm21-observation-cost',
    async setup(env) {
      medium = await env.mount('fixture', { adapter: 'fixture', ownership: 'owned', config: null }, request('mount'));
      // Keep Agent count constant across observer settings.
      for (let i = 0; i < 32; i++) unrelated.push(await env.spawn({ name: 'unrelated-' + i, profile: 'peer' }, request('spawn')));
    },
    async controller(env) {
      ready.resolve(); await proceed.promise;
      for (let i = 0; i < config.reads; i++) {
        const start = now();
        const result = await env.invoke(medium, 'read', {}, request('read'));
        timings.push(now() - start); assert.equal(result.value, 17); delivery.push(result.value);
      }
      await env.finish(null, request('finish'));
    },
  };
  const handle = await host.start(program, null, limits(32), request('run'));
  await ready.promise;
  const snap = await handle.snapshot();
  const abort = new AbortController();
  const targets = config.observers === 'full' ? [handle.run] : unrelated.slice(0, Number(config.observers));
  const watching = targets.map(async (target, i) => {
    observed[i] = { count: 0, kinds: {}, latencyMs: [] };
    try {
      for await (const fact of handle.watch(target, { after: snap.cursor, signal: abort.signal })) {
        observed[i].count++; observed[i].kinds[fact.kind] = (observed[i].kinds[fact.kind] ?? 0) + 1;
        // Wall-clock observation latency includes timestamp rounding; no artificial high precision.
        observed[i].latencyMs.push(Math.max(0, Date.now() - Date.parse(fact.at)));
      }
    } catch (error) { watchErrors.push({ observer: i, code: error.code ?? error.name }); }
  });
  await new Promise(resolve => setImmediate(resolve));
  const start = now(); proceed.resolve(); await handle.result(); const elapsedMs = now() - start;
  await Promise.all(watching); abort.abort();
  assert.equal(reads, config.reads); assert.equal(delivery.length, config.reads);
  const record = await checkedRecord(handle);
  const stale = handle.watch(handle.run, { after: snap.cursor })[Symbol.asyncIterator]();
  let staleResult;
  try { const first = await stale.next(); staleResult = { done: first.done, firstKind: first.value?.kind }; }
  catch (error) { staleResult = { code: error.code ?? error.name }; }
  finally { await stale.return?.(); }
  return { elapsedMs, invokeLatencyMs: timings, observers: observed, watchErrors, staleResult, independent: { reads, value: 17, resultSha256: sha(JSON.stringify(delivery)), agentCount: unrelated.length, observerCount: targets.length }, record };
}
async function run() {
  const cpu = process.cpuUsage(), start = now(), memoryBefore = process.memoryUsage();
  const sample = config.suite === 'workspace' ? await workspace() : await observation();
  return { config, package: api.identity, loadMs, totalMs: now() - start, cpu: process.cpuUsage(cpu), memoryBefore, memoryAfter: process.memoryUsage(), processPeakRssKiB: process.resourceUsage().maxRSS, ...sample };
}
try {
  if (config.phase === 'steady') {
    // Warm module/JIT/OS caches in this isolated process; keep warmup evidence separate.
    const warm = await run();
    await writeFile(join(root, 'warmup.json'), JSON.stringify(warm));
    for (const name of ['workspaces', 'published', 'seed']) await rm(join(root, name), { recursive: true, force: true });
  }
  console.log(JSON.stringify(await run()));
} catch (error) {
  console.error(error.stack); process.exitCode = 1;
}
