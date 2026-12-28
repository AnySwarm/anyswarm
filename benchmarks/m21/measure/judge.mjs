// Controlled local Judge measurement. Invoke explicitly; never runs on import.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { distribution, environment, limits, now, options, req, sdk, sha } from './common.mjs';

const design = '8cfa53c372736c932e8a9f2be5875cc6a5c4b4f0';
const script = fileURLToPath(import.meta.url);
const serviceScript = fileURLToPath(new URL('../judge.py', import.meta.url));
const fixedText = 'M21 controlled Judge input v1';
const digest = sha(fixedText);
const errorView = error => ({ name: error?.name, code: error?.code, message: error?.message ?? String(error) });
const epoch = () => Date.now();
async function publicBuild(root) {
  const pkg = JSON.parse(await readFile(join(resolve(root), 'package.json'), 'utf8'));
  const target = pkg.exports['./build']?.default;
  assert.ok(target?.startsWith('./dist/'), 'Compiled public build entry required');
  return import(pathToFileURL(join(resolve(root), target)).href);
}
async function officialClient(root) {
  const require = createRequire(join(resolve(root), 'package.json'));
  const clientPath = require.resolve('@modelcontextprotocol/sdk/client/index.js');
  const transportPath = require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([import(pathToFileURL(clientPath)), import(pathToFileURL(transportPath))]);
  return { Client, StreamableHTTPClientTransport, identity: { clientSha256: sha(await readFile(clientPath)), transportSha256: sha(await readFile(transportPath)) } };
}
async function server(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await Promise.all([writeFile(join(root, 'ready'), ''), writeFile(join(root, 'delay'), '')]);
  const process = spawn('python3', ['-I', '-B', serviceScript, root], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  process.stderr.on('data', data => { stderr += data; });
  const port = await new Promise((yes, no) => {
    let text = '';
    const timer = setTimeout(() => { process.kill('SIGKILL'); no(Error('Judge startup timeout')); }, 10000);
    process.once('error', error => { clearTimeout(timer); no(error); });
    process.once('exit', code => { clearTimeout(timer); no(Error('Judge exited during startup: ' + code)); });
    process.stdout.on('data', data => { text += data; if (text.includes('\n')) { clearTimeout(timer); yes(Number(text.split('\n')[0])); } });
  });
  assert.ok(Number.isInteger(port) && port > 0);
  return { url: `http://127.0.0.1:${port}/mcp`, async stop() {
    if (process.exitCode !== null) return { stopped: true, stderr };
    const done = new Promise(resolveExit => process.once('exit', resolveExit));
    process.kill('SIGTERM');
    const timer = setTimeout(() => process.kill('SIGKILL'), 2000);
    await done; clearTimeout(timer); return { stopped: true, stderr };
  } };
}
async function ledger(path) {
  try { return (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
function decode(value) {
  // Both paths inspect the same official MCP CallToolResult envelope.
  if (value?.digest === digest) return value;
  const texts = value?.content?.filter(item => item.type === 'text').map(item => item.text);
  if (texts?.length === 1) return JSON.parse(texts[0]);
  throw Error('Judge result has no decodable digest');
}
async function sample(arg, api, candidate, native, service, root, count, label) {
  const directory = join(root, label), workspaceRoot = join(directory, 'workspaces');
  await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
  const beforeLedger = (await ledger(join(root, 'service', 'ledger'))).length;
  const requests = [], active = new Map(), paths = new Map();
  const sharing = [], reading = [], trace = [], authority = [];
  const envelope = { ...limits(2), maxMembers: 2, maxActivations: 2, maxConcurrent: 2, deadlineMs: 30000, turnMs: 30000 };
  let handle, connection, nativeClient, report, verification, recordBytes = 0;
  let failure, serial = 0;
  const request = name => req(name + '-' + serial++);
  const published = Promise.withResolvers();
  // This fixture is trusted in-process code with separate real directories, not OS isolation.
  const provider = {
    processLocal: true, capabilities: [],
    async allocate(agent) {
      const path = join(workspaceRoot, agent.id); await mkdir(path);
      await writeFile(join(path, 'input.txt'), fixedText);
      const lease = { provider: 'judge-measure-local', deployment: agent.run, resourceKey: agent.id, generation: agent.generation };
      active.set(agent.id, lease); paths.set(agent.id, path); return lease;
    },
    async find(agent) { return active.has(agent.id) ? [active.get(agent.id)] : []; },
    async release(lease) { const at = now(); await rm(paths.get(lease.resourceKey), { recursive: true }); active.delete(lease.resourceKey); trace.push({ stage: 'release', elapsedMs: now() - at }); return 'released'; },
  };
  const started = now(), startedEpoch = epoch(), cpu = process.cpuUsage();
  try {
    if (arg.side === 'native') {
      nativeClient = new native.Client({ name: 'm21-native-integration', version: '1' });
      await nativeClient.connect(new native.StreamableHTTPClientTransport(new URL(service.url)));
      const visible = []; let cursor;
      do { const page = await nativeClient.listTools(cursor ? { cursor } : {}); visible.push(...page.tools); cursor = page.nextCursor; } while (cursor);
      assert.ok(visible.some(tool => tool.name === 'check'));
      for (let index = 0; index < count; index++) {
        const identity = label + '-native-' + index, enqueueAt = epoch(), begin = now();
        const reply = await nativeClient.callTool({ name: 'check', arguments: { text: fixedText }, _meta: { 'anyswarm/operationId': identity } });
        assert.equal(decode(reply).digest, digest);
        requests.push({ index, identity, enqueueAt, returnedAt: epoch(), elapsedMs: now() - begin, digest, requestPhase: index ? 'warm-call' : 'first-call' });
      }
    } else {
      const descriptor = await candidate.mcp(service.url, { check: 'read' }, { name: 'judge' });
      const managed = { manifest: { share: { topic: 'state', effect: 'write' }, read: { topic: 'state', effect: 'read' } }, run(tx, action) {
        if (action.op === 'share') { tx.put('result', action.input); return null; }
        return tx.get('result') ?? null;
      } };
      const reader = api.scriptExecutor(async port => {
        await published.promise;
        const [{ medium }] = (await port.bindings()).filter(binding => binding.name === 'results');
        const read = await port.invoke(medium, 'read', {}, request('actual-read'));
        assert.deepEqual(read.value, { digest, count }); reading.push({ at: epoch(), operationId: read.operationId, digest, count });
      });
      const checker = api.scriptExecutor(async port => {
        try {
          assert.equal(await readFile(join(paths.get(port.self.id), 'input.txt'), 'utf8'), fixedText);
          const bindings = await port.bindings(), judge = bindings.find(binding => binding.name === 'judge').medium, results = bindings.find(binding => binding.name === 'results').medium;
          await assert.rejects(port.invoke(judge, 'unlisted', { text: fixedText }, request('hidden')), { code: 'DENIED' });
          authority.push({ operation: 'unlisted', outcome: 'denied-before-service' });
          for (let index = 0; index < count; index++) {
            const enqueueAt = epoch(), begin = now();
            const reply = await port.invoke(judge, 'check', { text: fixedText }, request('check'));
            assert.equal(decode(reply.value).digest, digest);
            requests.push({ index, identity: reply.operationId, enqueueAt, returnedAt: epoch(), elapsedMs: now() - begin, digest, requestPhase: index ? 'warm-call' : 'first-call' });
          }
          const shared = await port.invoke(results, 'share', { digest, count }, request('share'));
          sharing.push({ at: epoch(), operationId: shared.operationId, sourceIdentities: requests.map(request => request.identity), digest, count }); published.resolve();
        } catch (error) { published.reject(error); throw error; }
      });
      const profiles = { checker: { provider, executor: checker }, reader: { provider, executor: reader } };
      if (arg.side === 'author') {
        const results = candidate.defineMedium({ name: 'results', managed, tools: [], grants: [{ topic: 'state', ops: ['share', 'read'] }] });
        const { deadlineMs: _deadline, ...authorLimits } = envelope;
        handle = await candidate.startSwarm({ profiles, directory: join(directory, 'host'), timeout: '30s', limits: authorLimits }, {
          name: 'judge-cost', until: 'initial-turns',
          async setup(s) {
            await s.spawn({ name: 'checker', profile: 'checker', use: [descriptor, results.only('share')], prompt: null });
            await s.spawn({ name: 'reader', profile: 'reader', use: [results.only('read')], prompt: null });
          },
        });
      } else {
        connection = descriptor.connect();
        const host = api.createHost({ profiles, directory: join(directory, 'host'), managed: { results: managed }, attached: { [descriptor.attached]: () => connection } });
        const turns = [];
        handle = await host.start({ name: 'judge-cost', async setup(s) {
          const judge = await s.mount('judge', { adapter: descriptor.attached, ownership: 'attached', config: {} }, request('judge'));
          const results = await s.mount('results', { adapter: 'results', ownership: 'owned', config: {} }, request('results'));
          for (const name of ['checker', 'reader']) {
            const member = await s.spawn({ name, profile: name }, request('spawn'));
            if (name === 'checker') await s.bind(member, judge, descriptor.grants, { ...request('judge-grant'), ifVersion: 0 });
            await s.bind(member, results, [{ topic: 'state', ops: [name === 'checker' ? 'share' : 'read'] }], { ...request('result-grant'), ifVersion: 0 });
            turns.push(await s.activate(member, null, request('initial')));
          }
        }, async controller(c) {
          const pending = new Map(turns.map(turn => [turn.id, turn]));
          while (pending.size) {
            const { activation, state } = await api.waitForAny(c, pending.values(), { signal: c.signal });
            assert.equal(state, 'settled'); pending.delete(activation.id);
          }
          await c.finish(null, request('complete'));
        } }, null, envelope, request('run'));
      }
      report = await handle.result();
      assert.equal(report.outcome, 'completed'); assert.equal(report.resources, 'released'); assert.equal(report.execution, 'stopped'); assert.deepEqual(report.unresolved, []);
      const bytes = await handle.exportRecord(); recordBytes = bytes.length;
      verification = api.openRecord(bytes).verify();
      await writeFile(join(directory, 'record.json'), bytes);
      assert.equal(requests.length, count); assert.equal(sharing.length, 1); assert.equal(reading.length, 1);
    }
  } catch (error) { failure = errorView(error); }
  finally {
    if (handle) try { await handle.stop(request('cleanup')); report = await handle.result(); } catch (error) { trace.push({ stage: 'stop-error', error: errorView(error) }); }
    if (connection) try { await connection.disconnect(); } catch (error) { trace.push({ stage: 'disconnect-error', error: errorView(error) }); }
    if (nativeClient) try { await nativeClient.close(); } catch (error) { trace.push({ stage: 'native-close-error', error: errorView(error) }); }
  }
  const elapsedMs = now() - started;
  const serviceRows = (await ledger(join(root, 'service', 'ledger'))).slice(beforeLedger);
  const received = serviceRows.filter(row => row.name === 'check'), completed = serviceRows.filter(row => row.name === 'check.done');
  const correlated = requests.map(request => {
    const admissions = received.filter(row => row.identity === request.identity), completions = completed.filter(row => row.identity === request.identity);
    return { ...request, serviceReceivedMicros: admissions[0]?.at ?? null, serviceCompletedMicros: completions[0]?.at ?? null,
      receivedCount: admissions.length, completedCount: completions.length,
      unknownSegments: ['enqueue-to-wire-send (wire not instrumented)', 'server-to-native parsing boundary'],
      segmentsMs: { serviceCheck: admissions.length === 1 && completions.length === 1 ? (completions[0].at - admissions[0].at) / 1000 : null,
        enqueueToServiceReceivedApprox: admissions.length === 1 ? admissions[0].at / 1000 - request.enqueueAt : null,
        serviceCompletedToReturnedApprox: completions.length === 1 ? request.returnedAt - completions[0].at / 1000 : null } };
  });
  const independent = { expected: count, returned: requests.length, received: received.length, completed: completed.length,
    duplicates: received.length - new Set(received.map(row => row.identity)).size,
    wrongDigests: received.filter(row => row.digest !== digest).length,
    unauthorizedServiceCalls: serviceRows.filter(row => !['check', 'check.done'].includes(row.name)).length,
    uncorrelatedServiceCalls: received.filter(row => !requests.some(request => request.identity === row.identity)).length,
    lostOrMisreported: correlated.filter(row => row.receivedCount !== 1 || row.completedCount !== 1).length,
    shared: sharing.length, actualReads: reading.length, activeLeases: active.size, residualWorkspaces: (await readdir(workspaceRoot)).length };
  const valid = !failure && independent.expected === independent.returned && independent.received === count && independent.completed === count &&
    !independent.duplicates && !independent.unauthorizedServiceCalls && !independent.wrongDigests && !independent.uncorrelatedServiceCalls && !independent.lostOrMisreported && !independent.activeLeases && !independent.residualWorkspaces;
  return { status: valid ? 'passed' : 'failed', failure, elapsedMs, firstServiceResultMs: requests[0] ? requests[0].returnedAt - startedEpoch : null, cpu: process.cpuUsage(cpu), processPeakRssKiB: process.resourceUsage().maxRSS,
    independent, requests: correlated, sharing, reading, authority, trace, report, verification, recordBytes,
    pendingCleanups: [...active.keys()], unknownOperations: report?.unresolved ?? [],
    guarantees: arg.side === 'native' ? 'integration baseline only: no Host/workspace/receipt/shared-read guarantees' : 'matched Host bounds, per-member private directories, exact turns, command receipts, share/read and cleanup',
    blindSpots: ['trusted script executor does not isolate filesystem or network', 'wire-send timing unavailable', 'epoch correlation has millisecond client precision; negative rounded intervals retained', 'process peak RSS includes warmup', 'no model inference or remote service measured'] };
}
async function worker(arg) {
  const root = resolve(arg.directory); await mkdir(root, { recursive: true, mode: 0o700 });
  const loaded = now(), candidate = await sdk(arg.candidate), baseApi = arg.side === 'manual' ? await sdk(arg.baseline) : candidate;
  const api = arg.side === 'manual' ? { ...baseApi, ...await publicBuild(arg.baseline) } : candidate;
  const native = await officialClient(arg['mcp-root'] ?? arg.candidate);
  const loadMs = now() - loaded, service = await server(join(root, 'service'));
  let result, cleanup, warmup;
  try {
    if (arg.phase === 'steady') {
      warmup = await sample(arg, api, candidate, native, service, root, Number(arg.requests), 'warmup');
      await writeFile(join(root, 'warmup.json'), JSON.stringify(warmup));
    }
    result = await sample(arg, api, candidate, native, service, root, Number(arg.requests), 'measured');
    if (warmup && warmup.status !== 'passed') { result.status = 'failed'; result.failure = { message: 'Warmup failed; inspect warmup.json' }; }
  } finally { cleanup = await service.stop(); }
  return { ...result, warmupStatus: warmup?.status ?? 'not-requested', loadMs, package: api.identity, candidatePackage: candidate.identity, officialMcp: native.identity, serviceCleanup: cleanup, environment: environment() };
}
async function main(arg) {
  for (const key of ['baseline', 'candidate', 'output']) assert.ok(arg[key], 'Required --' + key);
  const rounds = Number(arg.rounds ?? 5), count = Number(arg.requests ?? 256);
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 5, 'At least five alternating rounds');
  assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 8192);
  const output = resolve(arg.output); await mkdir(output, { recursive: false, mode: 0o700 });
  const methodology = { schema: 1, issue: 417, design, environment: environment(), rounds, requestsPerSample: count, fixedInputSha256: digest,
    serviceSha256: sha(await readFile(serviceScript)), scriptSha256: sha(await readFile(script)), commonSha256: sha(await readFile(new URL('./common.mjs', import.meta.url))), serviceDelayMs: 5,
    phases: { cold: 'fresh subprocess, modules and service; OS caches not flushed', steady: 'one full warmup, same process/service, fresh Host/client/workspaces; warmup saved separately' },
    comparison: 'author candidate versus handwired repaired-baseline Host using identical candidate MCP adapter; native is integration only',
    resources: { members: 2, maxConcurrent: 2, maxActivations: 2, runDeadlineMs: 30000, turnMs: 30000, requests: count },
    scope: 'controlled local Judge, no model calls; not an independent user usability trial',
    timingBoundaries: { elapsedMs: 'descriptor discovery/client connection, Host workspace preparation, calls, share/read, shutdown, record export/verification and client close; excludes module/package hashing, Python service launch/shutdown', loadMs: 'package import plus identity hashing and official client import; retained separately', serviceDelayMs: '5ms fixed inside every check; service received/completed ledger bounds include that delay' },
    userMeasurements: { filesChanged: 'requires separate clean-consumer trial', configurationVolume: 'script source available for review; no automatic simplicity score', firstSuccessMs: 'not measured for a new user', helpPoints: 'not measured' },
  };
  await writeFile(join(output, 'methodology.json'), JSON.stringify(methodology, null, 2));
  const rows = [];
  for (let round = 0; round < rounds; round++) for (const phase of ['cold', 'steady']) {
    for (const side of round % 2 ? ['manual', 'author', 'native'] : ['author', 'manual', 'native']) {
      const directory = join(output, `${round}-${phase}-${side}`); await mkdir(directory, { mode: 0o700 });
      const args = [script, '--worker', 'true', '--side', side, '--phase', phase, '--baseline', resolve(arg.baseline), '--candidate', resolve(arg.candidate), '--directory', directory, '--requests', String(count), '--mcp-root', resolve(arg['mcp-root'] ?? arg.candidate)];
      const row = await new Promise(resolveChild => {
        const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
        let stdout = '', stderr = '', timedOut = false;
        child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
        const timer = setTimeout(() => { timedOut = true; try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch {}  }, 180000);
        child.once('error', error => { clearTimeout(timer); resolveChild({ status: 'failed', failure: errorView(error) }); });
        child.once('close', async code => {
          clearTimeout(timer); await writeFile(join(directory, 'stderr.txt'), stderr);
          try { if (code !== 0) throw Error('Worker exit ' + code); resolveChild(JSON.parse(stdout)); }
          catch (error) { resolveChild({ status: 'failed', failure: errorView(error), timedOut, pendingCleanups: ['worker terminated; inspect service and workspace evidence'], unknownOperations: ['worker evidence incomplete'] }); }
        });
      });
      const sample = { round, phase, side, ...row }; rows.push(sample);
      await writeFile(join(directory, 'sample.json'), JSON.stringify(sample, null, 2));
      await writeFile(join(output, 'samples.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      process.stderr.write(`Judge ${round + 1}/${rounds} ${phase} ${side}: ${sample.status}\n`);
    }
  }
  const groups = [];
  for (const phase of ['cold', 'steady']) for (const side of ['author', 'manual', 'native']) {
    const selected = rows.filter(row => row.phase === phase && row.side === side), passed = selected.filter(row => row.status === 'passed');
    groups.push({ phase, side, samples: selected.length, passed: passed.length, failed: selected.length - passed.length,
      elapsedMs: distribution(passed.map(row => row.elapsedMs)), invokeLatencyMs: distribution(passed.flatMap(row => row.requests.map(request => request.elapsedMs))),
      serviceCheckMs: distribution(passed.flatMap(row => row.requests.map(request => request.segmentsMs.serviceCheck).filter(value => value !== null))),
      pendingCleanups: selected.flatMap(row => row.pendingCleanups ?? []), unknownOperations: selected.flatMap(row => row.unknownOperations ?? []),
      guarantees: side === 'native' ? 'integration baseline; never pooled into same-guarantee performance comparison' : 'same Host/workspace/timeout/receipt/shared-read/cleanup workload' });
  }
  const comparisons = [];
  for (let round = 0; round < rounds; round++) for (const phase of ['cold', 'steady']) {
    const pair = rows.filter(row => row.round === round && row.phase === phase && row.side !== 'native');
    comparisons.push({ round, phase, sameGuaranteesValidated: pair.length === 2 && pair.every(row => row.status === 'passed' && row.independent.shared === 1 && row.independent.actualReads === 1 && row.report?.unresolved.length === 0) });
  }
  await writeFile(join(output, 'comparison.json'), JSON.stringify({ schema: 1, groups, comparisons, methodology,
    unknownSegments: ['wire send cannot be separated from client enqueue-to-service interval', 'native return parsing cannot be separated from service-completion-to-return'],
    limits: ['no absolute timing CI threshold', 'sequential service calls; no scaling/concurrent-request conclusion', 'same-machine wall clock correlation only', 'clean-user trial and real backend/model verification remain separate'],
  }, null, 2));
  if (rows.some(row => row.status !== 'passed')) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const arg = options(process.argv.slice(2));
  try { if (arg.worker === 'true') process.stdout.write(JSON.stringify(await worker(arg)) + '\n'); else await main(arg); }
  catch (error) { process.stderr.write(JSON.stringify(errorView(error)) + '\n'); process.exitCode = 1; }
}
