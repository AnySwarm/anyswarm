// Controlled correctness diagnostics, excluded from historical workload metrics.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setImmediate as drain } from 'node:timers/promises';

export function verifyBoundary(summary) {
  const failures = [];
  if (summary.reads !== summary.requested || summary.wrongValues !== 0) failures.push('actual-read-evidence');
  if (JSON.stringify(summary.inputs) !== '[1,2]' || JSON.stringify(summary.control) !== '[1,2]')
    failures.push('authoritative-progression');
  if (summary.callbackOverlap !== false) failures.push('callback-reentry');
  if (
    summary.outcome !== 'completed' ||
    summary.execution !== 'stopped' ||
    summary.resources !== 'released' ||
    summary.unresolved !== 0
  )
    failures.push('terminal');
  if (summary.allocations !== 1 || summary.releases !== 1 || summary.residualDirectories !== 0)
    failures.push('actual-release');
  if (summary.staleCursor !== 'GAP') failures.push('stale-observer');
  if (summary.requested > 65536) {
    if (summary.evidence !== 'partial' || summary.recordVerdict !== 'inconclusive' || !(summary.omitted > 0))
      failures.push('archive-coverage');
  } else if (summary.recordVerdict !== 'consistent' || summary.omitted !== 0)
    failures.push('archive-consistency');
  return { status: failures.length ? 'FAIL' : 'PASS', failures };
}
export function compareBoundary(left, right) {
  const fields = [
    'requested',
    'reads',
    'wrongValues',
    'inputs',
    'control',
    'callbackOverlap',
    'outcome',
    'execution',
    'resources',
    'unresolved',
    'allocations',
    'releases',
    'residualDirectories',
    'staleCursor',
    'evidence',
    'recordVerdict',
    'omitted',
  ];
  const differences = fields.filter((key) => JSON.stringify(left[key]) !== JSON.stringify(right[key]));
  return {
    status:
      differences.length || verifyBoundary(left).status !== 'PASS' || verifyBoundary(right).status !== 'PASS'
        ? 'DIVERGED'
        : 'MATCH',
    differences,
  };
}

async function load(root) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@anyswarm/core');
  async function entry(name) {
    const file = pkg.exports[name]?.default;
    assert.ok(typeof file === 'string' && file.startsWith('./dist/'), 'Missing installed public export');
    return import(pathToFileURL(join(root, file)).href);
  }
  const [api, adapters] = await Promise.all([entry('.'), entry('./adapters')]);
  const digest = createHash('sha256')
    .update(await readFile(join(root, pkg.exports['.'].default)))
    .digest('hex');
  return {
    ...api,
    ...adapters,
    identity: { name: pkg.name, version: pkg.version, publicEntrySha256: digest },
  };
}

function privateDirectories(root) {
  let allocations = 0,
    releases = 0;
  const leases = new Map();
  const provider = {
    processLocal: true,
    capabilities: [],
    async allocate(agent) {
      const lease = {
        provider: 'controlled-directory',
        deployment: agent.run,
        resourceKey: 'lease-' + ++allocations,
        generation: agent.generation,
      };
      await mkdir(join(root, lease.resourceKey));
      leases.set(agent.id, lease);
      return lease;
    },
    async find(agent) {
      return leases.has(agent.id) ? [leases.get(agent.id)] : [];
    },
    async release(lease) {
      // The fixture proves actual absence independently of the returned receipt.
      await rm(join(root, lease.resourceKey), { recursive: true });
      for (const [id, known] of leases)
        if (known.resourceKey === lease.resourceKey && known.generation === lease.generation)
          leases.delete(id);
      releases++;
      return 'released';
    },
  };
  return { provider, counts: () => ({ allocations, releases }) };
}

export async function overflow(api, directory, count, observer) {
  assert.ok(Number.isSafeInteger(count) && count > 1024);
  assert.ok(['off', 'lagged', 'removed'].includes(observer));
  await mkdir(directory, { recursive: false, mode: 0o700 });
  const workspace = join(directory, 'leases');
  await mkdir(workspace);
  const lease = privateDirectories(workspace);
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const inputs = [],
    control = [];
  let member,
    reads = 0,
    wrongValues = 0,
    busy = false,
    callbackOverlap = false;
  const medium = api.defineMedium({
    name: 'noise',
    operations: {
      read: {
        topic: 'state',
        effect: 'read',
        description: 'Read fixed data',
        inputSchema: { type: 'object' },
      },
      append: {
        topic: 'state',
        effect: 'write',
        description: 'Seed fixed data',
        inputSchema: { type: 'object' },
      },
    },
    run(tx, action) {
      if (action.op === 'append') tx.append('state', { value: 17 });
      return 17;
    },
  });
  const executor = api.scriptExecutor(async (port) => {
    const input = port.cause.kind === 'change' ? -1 : port.cause.value;
    inputs.push(input);
    if (input !== 1) return;
    entered.resolve();
    await gate.promise;
    const binding = (await port.bindings()).find((x) => x.name === 'noise');
    await port.invoke(binding.medium, 'append', {}, { requestId: 'seed' });
    for (let n = 0; n < count; n++) {
      const result = await port.readTopic(
        { medium: binding.medium, topic: 'state' },
        { after: 'beginning', limit: 1 },
        { requestId: 'read-' + n },
      );
      reads++;
      if (result.items.length !== 1 || result.items[0].data.value !== 17) wrongValues++;
    }
  });
  const run = await api.startSwarm(
    { profiles: { peer: { provider: lease.provider, executor } }, timeout: '5m', window: 1024 },
    {
      name: 'controlled-diagnostic-boundary',
      async setup(s) {
        member = await s.spawn({ name: 'critical', profile: 'peer', use: [medium], prompt: 1 });
      },
      async onEvent(s, event) {
        callbackOverlap ||= busy;
        busy = true;
        try {
          await drain();
          if (event.kind !== 'settled') return;
          control.push(inputs.length);
          if (inputs.length === 1) await s.input(member, 2);
          else await s.finish({ delivered: [1, 2], reads: count });
        } finally {
          busy = false;
        }
      },
    },
  );
  let iterator, first;
  const abort = new AbortController();
  try {
    await entered.promise;
    const before = await run.snapshot();
    if (observer !== 'off') {
      iterator = run.watch(run.run, { after: before.cursor, signal: abort.signal })[Symbol.asyncIterator]();
      // Consume one event, then intentionally stop draining the real observer.
      first = iterator.next();
    }
    if (observer === 'removed') {
      abort.abort();
      await first;
      await iterator.return?.();
    }
    gate.resolve();
    const report = await run.result();
    if (observer === 'lagged') {
      await first;
      await assert.rejects(iterator.next(), { code: 'GAP' });
    }
    const stale = run.watch(run.run, { after: before.cursor })[Symbol.asyncIterator]();
    let staleCursor;
    try {
      await stale.next();
      staleCursor = 'unexpected-success';
    } catch (error) {
      staleCursor = error.code ?? error.name;
    } finally {
      await stale.return?.();
    }
    const exportAt = performance.now(),
      exported = await run.exportRecord(),
      exportMs = performance.now() - exportAt;
    await writeFile(join(directory, 'record.json'), exported);
    const recordSha256 = createHash('sha256').update(exported).digest('hex');
    const raw = JSON.parse(Buffer.from(exported).toString());
    const reader = api.openRecord(exported),
      verdict = reader.verify();
    const summary = {
      schema: 1,
      traffic: 'synthetic-boundary',
      requested: count,
      observer,
      reads,
      wrongValues,
      inputs,
      control,
      callbackOverlap,
      outcome: report.outcome,
      execution: report.execution,
      resources: report.resources,
      unresolved: report.unresolved.length,
      ...lease.counts(),
      residualDirectories: (await readdir(workspace)).length,
      staleCursor,
      evidence: report.evidence,
      recordVerdict: verdict.verdict,
      omitted: raw.source.omitted,
      retainedFacts: raw.facts.length,
      exportBytes: exported.byteLength,
      recordSha256,
      exportMs,
      modelRequests: 0,
    };
    const verification = verifyBoundary(summary);
    await writeFile(
      join(directory, 'summary.json'),
      JSON.stringify({ ...summary, verification }, null, 2) + '\n',
    );
    assert.equal(verification.status, 'PASS', verification.failures.join(','));
    return summary;
  } finally {
    gate.resolve();
    abort.abort();
    await iterator?.return?.();
    await run.stop({ requestId: 'cleanup' });
  }
}

export async function deadline(api, directory) {
  await mkdir(directory, { recursive: false, mode: 0o700 });
  const samples = [];
  for (const mediumKind of ['managed', 'attached'])
    for (const expiry of ['run', 'turn', 'normal', 'sent']) {
      let elapsed = 0,
        calls = 0,
        lateAccepted = false;
      const time = mock.method(performance, 'now', () => elapsed);
      try {
        const invoke = () => {
          calls++;
          if (expiry === 'sent') elapsed = 1000;
          return 17;
        };
        const declaration =
          mediumKind === 'managed'
            ? {
                operations: {
                  write: {
                    topic: 'state',
                    effect: 'write',
                    description: 'Controlled write',
                    inputSchema: { type: 'object' },
                  },
                },
                run(tx) {
                  const value = invoke();
                  tx.put('value', value);
                  return value;
                },
              }
            : {
                attached: 'service',
                tools: [],
                grants: [{ topic: 'state', ops: ['write'] }],
                connect: () => ({
                  manifest: { write: { topic: 'state', effect: 'write' } },
                  capabilities: [],
                  async invoke() {
                    return { value: invoke(), effect: 'unverified' };
                  },
                  async disconnect() {},
                }),
              };
        const medium = api.defineMedium({ name: 'service', ...declaration });
        const peer = {
          provider: api.localProvider(),
          executor: api.scriptExecutor(async (port) => {
            const [{ medium }] = await port.bindings();
            try {
              await port.invoke(medium, 'write', {}, { requestId: 'before' });
            } catch {}
            if (expiry !== 'normal') elapsed = 1000;
            try {
              await port.invoke(medium, 'write', {}, { requestId: 'after' });
              lateAccepted = true;
            } catch {}
          }),
        };
        const run = await api.startSwarm(
          {
            profiles: { peer },
            timeout: expiry === 'turn' ? 3000 : 1000,
            limits: { turnMs: 1000 },
            until: 'initial-turns',
          },
          async (s) => {
            await s.spawn({ name: 'writer', profile: 'peer', use: [medium], prompt: null });
          },
        );
        const report = await run.result();
        assert.equal(calls, expiry === 'normal' ? 2 : 1);
        assert.equal(lateAccepted, expiry === 'normal');
        assert.equal(
          report.outcome,
          expiry === 'normal' ? 'completed' : expiry === 'turn' ? 'failed' : 'expired',
        );
        assert.equal(report.resources, 'released');
        assert.equal(report.execution, 'stopped');
        if (expiry === 'sent' && mediumKind === 'attached') assert.equal(report.unresolved.length, 1);
        const before = calls;
        await run.reconcile();
        assert.equal(calls, before);
        samples.push({
          mediumKind,
          expiry,
          calls,
          lateAccepted,
          outcome: report.outcome,
          execution: report.execution,
          resources: report.resources,
          unresolved: report.unresolved.length,
        });
      } finally {
        time.mock.restore();
      }
    }
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ schema: 1, traffic: 'synthetic-deadline', samples, modelRequests: 0 }, null, 2) + '\n',
  );
  return samples;
}

async function main() {
  const arg = {};
  for (let n = 2; n < process.argv.length; n += 2) {
    const name = process.argv[n],
      value = process.argv[n + 1];
    assert.ok(
      ['--package', '--out', '--counts', '--checks'].includes(name) && value !== undefined,
      'Invalid option',
    );
    assert.ok(!Object.hasOwn(arg, name.slice(2)), 'Repeated option');
    arg[name.slice(2)] = value;
  }
  assert.ok(arg.package && arg.out, 'Required --package installed/package --out fresh/directory');
  const output = resolve(arg.out),
    api = await load(resolve(arg.package));
  const checks = (arg.checks ?? 'overflow,deadline').split(',');
  assert.ok(checks.every((x) => ['overflow', 'deadline'].includes(x)));
  const counts = (arg.counts ?? '1025,65537').split(',').map(Number);
  assert.ok(counts.every((x) => Number.isSafeInteger(x) && x > 1024 && x <= 65537));
  await mkdir(output, { recursive: false, mode: 0o700 });
  const result = {
    schema: 1,
    traffic: 'synthetic-boundary',
    package: api.identity,
    overflow: [],
    pairs: [],
    deadlines: [],
    modelRequests: 0,
  };
  if (checks.includes('overflow'))
    for (const count of counts) {
      const baseline = await overflow(api, join(output, count + '-off'), count, 'off');
      result.overflow.push(baseline);
      for (const observer of count === 1025 ? ['lagged', 'removed'] : ['lagged']) {
        const candidate = await overflow(api, join(output, count + '-' + observer), count, observer);
        result.overflow.push(candidate);
        const comparison = compareBoundary(baseline, candidate);
        result.pairs.push({ count, observer, ...comparison });
        assert.equal(comparison.status, 'MATCH');
      }
    }
  if (checks.includes('deadline')) result.deadlines = await deadline(api, join(output, 'deadline'));
  await writeFile(join(output, 'comparison.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
