import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createCollector, verifyCapture } from './collector.mjs';
const args = Object.fromEntries(process.argv.slice(2).reduce((rows, value, i, all) => i % 2 ? rows : [...rows, [value.slice(2), all[i + 1]]], []));
const root = resolve(args.package), rootOut = resolve(args.out);
assert.ok(['T', 'S'].includes(args.program));
assert.ok(['on', 'off'].includes(args.observer));
await mkdir(rootOut, { recursive: false, mode: 0o700 });
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@anyswarm/core');
const load = name => import(pathToFileURL(join(root, pkg.exports[name].default)).href);
const api = await load('.'), sessions = await load('./sessions');
const example = path => import(pathToFileURL(join(root, 'dist/examples/swarm-program/expressiveness/reference', path + '.js')).href);
async function measure(out) {
await mkdir(out, { recursive: false, mode: 0o700 });
const collector = createCollector({ capacity: Number(args.capacity ?? 4096) });
const native = fileURLToPath(new URL('./native.mjs', import.meta.url));
const active = new Map(), alloc = [], released = [], semantics = [], protocol = [], completed = new Map();
const aliases = new Map(), turns = new Map();
const alias = (map, id, prefix) => { if (!map.has(id)) map.set(id, prefix + (map.size + 1)); return map.get(id); };
const emit = (kind, fields = {}) => { if (args.observer === 'on') collector.emit({ kind, ...fields }); };
const names = args.program === 'T' ? ['lead', 'reader', 'helper', 'writer'] : ['red', 'blue', 'green', 'gold'];
for (const name of names) completed.set(name, Promise.withResolvers());
let count = 0;
const fault = args.fault ?? 'none';
assert.ok(['none', 'lost-reply', 'stop-failure'].includes(fault));
let withheld = false;
function environment() {
  const provider = {
    processLocal: true, capabilities: [],
    async allocate(agent) { const lease = { provider: 'controlled', deployment: agent.run, resourceKey: agent.id, generation: agent.generation }; alloc.push(agent.id); return lease; },
    async find(agent) { return released.includes(agent.id) ? [] : alloc.includes(agent.id) ? [{ provider: 'controlled', deployment: agent.run, resourceKey: agent.id, generation: agent.generation }] : []; },
    async release(lease) { released.push(lease.resourceKey); return 'released'; },
  };
  return {
    provider,
    async execute(lease, _command, io) {
      const frame = JSON.parse(io.input), prompt = JSON.parse(frame.prompt), rank = names.indexOf(prompt.actor);
      assert.ok(rank >= 0);
      if (rank) await completed.get(names[rank - 1]).promise;
      if (io.signal.aborted) { completed.get(prompt.actor).resolve(); return 'failed'; }
      const identity = { agent: alias(aliases, frame.self.id, 'a'), generation: frame.self.generation, activation: alias(turns, frame.activation.id, 't') };
      emit('native.start', identity);
      const child = spawn(process.execPath, [native], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
      const errors = []; child.stderr.on('data', b => errors.push(b.toString()));
      const exit = new Promise(resolveExit => child.once('close', code => resolveExit(code)));
      active.set(lease.resourceKey, { child, exit });
      const cancel = () => child.kill('SIGTERM');
      io.signal.addEventListener('abort', cancel, { once: true });
      child.stdin.write(io.input + '\n');
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          const data = JSON.parse(line);
          const fields = { ...identity, call: data.id, op: data.name };
          if (data.type === 'call') { count++; emit('native.queued', fields); protocol.push([prompt.actor, data.id, data.name]); }
          emit('native.begin', fields);
          const reply = await io.onLine(line);
          emit('native.return', { ...fields, status: reply ? (JSON.parse(reply).ok ? 'confirmed' : 'rejected') : 'none' });
          if (reply) {
            const r = JSON.parse(reply);
            assert.equal(r.ok, true);
            semantics.push([prompt.actor, data.name, r.value]);
            if (fault === 'lost-reply' && !withheld) withheld = true;
            else if (!child.stdin.destroyed) child.stdin.write(reply + '\n');
          }
        }
        assert.equal(await exit, 0, errors.join(''));
        emit('native.end', identity);
        return 'settled';
      } finally {
        io.signal.removeEventListener('abort', cancel);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await exit;
        active.delete(lease.resourceKey);
        completed.get(prompt.actor).resolve();
      }
    },
    async stop(lease) { const running = active.get(lease.resourceKey); if (running) { running.child.kill('SIGTERM'); await running.exit; } return fault === 'stop-failure' ? 'unknown' : 'stopped'; },
    async readFile() { throw Error('No fixture file route'); },
  };
}
let trial;
const stamp = actor => JSON.stringify({ program: args.program, actor });
if (args.program === 'T') {
  const { teamsTrial } = await example('teams/program');
  trial = teamsTrial({ lead: names[0], members: names.slice(1), autoDelivery: false, initial: Object.fromEntries(names.map(n => [n, stamp(n)])) });
} else {
  const { scaleMASTrial } = await example('scalemas/program');
  trial = scaleMASTrial({ members: names, resources: [{ address: 'source', text: '1998' }], prompt: 'controlled', memberPrompts: Object.fromEntries(names.map(n => [n, stamp(n)])), autoSteps: false });
}
const profiles = Object.fromEntries(Object.entries(trial.roles).map(([name, role]) => [name, sessions.sessionProfile({ command: { command: process.execPath }, environment: environment(), settings: { backend: 'fixture', model: 'fixed-responses', effort: 'medium', workspace: 'tools-only', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture' }, tools: role.tools })]));
const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
const cpu = process.cpuUsage(), start = performance.now();
const host = api.createHost({ profiles, managed: trial.managed, attached: trial.attached });
const handle = await host.start(trial.program, null, { ...trial.limits, deadlineMs: fault === 'lost-reply' ? 300 : 10000, turnMs: fault === 'lost-reply' ? 150 : 8000 }, { requestId: 'controlled' });
// Teams' controlled path deliberately stays open after its scripted work.
if (args.program === 'T' && fault !== 'lost-reply') {
  await completed.get(names.at(-1)).promise;
  for (const member of trial.agents.values()) {
    for (;;) {
      const snapshot = await handle.snapshot(member);
      if (!snapshot.state.activation) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  await handle.stop({ requestId: 'stop' });
}
const report = await handle.result();
const workloadMs = performance.now() - start;
await writeFile(join(out, 'report-private.json'), JSON.stringify(report));
for (let n = 0; active.size && n < 100; n++) await new Promise(r => setTimeout(r, 1));
assert.equal(active.size, 0);
if (fault === 'none') {
  assert.equal(report.resources, 'released'); assert.equal(report.execution, 'stopped');
  assert.equal(new Set(released).size, 4); assert.equal(released.length, 4);
} else if (fault === 'stop-failure') {
  assert.equal(report.resources, 'pending'); assert.ok(report.unresolved.length);
} else {
  assert.equal(withheld, true); assert.notEqual(report.outcome, 'completed');
}
const exportStart = performance.now();const record = await handle.exportRecord();const exportMs = performance.now() - exportStart;
const exported = JSON.parse(Buffer.from(record).toString());
const recordKinds = {};
for (const fact of exported.facts) recordKinds[fact.kind] = (recordKinds[fact.kind] ?? 0) + 1;
let verdict;
if (fault === 'lost-reply') verdict = { status: 'INCONCLUSIVE', reason: 'missing-native-reply', completedCalls: semantics.length };
else if (args.program === 'T') {
  const tasks = trial.workspace.tasks;
  assert.deepEqual(tasks.map(x => x.status), ['completed', 'completed', 'completed']);
  assert.equal(tasks.find(x => x.id === 'report').owner, 'writer');
  assert.deepEqual(tasks.find(x => x.id === 'report').result, { value: 625 });
  const delivered = trial.workspace.deliveries.filter(x => x.actor === 'writer');
  assert.ok(delivered.some(x => x.messages.some(m => m.from === 'reader' && m.body === 'private-value=25')));
  verdict = { tasks: tasks.map(({ id, status, owner, result }) => ({ id, status, owner, result })), directPrivateUse: true };
} else {
  assert.equal(trial.store.messages.length, 4);
  assert.ok(trial.store.messages.slice(1).every(x => x.references.includes('m0') && x.artifact === '1998'));
  assert.equal(trial.store.messages[0].author, 'red');
  verdict = { publications: 4, peerVisits: 3, peerCitations: 3, actions: Object.values(trial.store.actions).sort(), steps: trial.store.groupStep };
}
loop.disable();
const collectorFlushStart = performance.now();
const capture = collector.close();
const capturedText = capture.events.map(x => JSON.stringify(x)).join('\n') + (capture.events.length ? '\n' : '');
await writeFile(join(out, 'events.jsonl'), capturedText);
const collectorFlushMs = performance.now() - collectorFlushStart;
const sample = { schema: 1, traffic: 'controlled', program: args.program, fault, observer: args.observer, packageVersion: pkg.version, workloadMs, exportMs, collectorFlushMs, exportBytes: Buffer.byteLength(record), cpu: process.cpuUsage(cpu), peakRssKiB: process.resourceUsage().maxRSS, eventLoopDelayMs: { samples: loop.count, mean: Number.isNaN(loop.mean) ? null : loop.mean / 1e6, max: loop.max / 1e6 }, calls: count, protocol, recordKinds, verdict, terminal: { outcome: report.outcome, resources: report.resources, execution: report.execution, unresolved: report.unresolved.length }, leases: { allocated: alloc.length, released: released.length, active: active.size }, capture: { ...capture, events: undefined }, verification: verifyCapture(capture), modelRequests: 0, limitations: ['Fixed decisions and deterministic causal barriers, not historical traffic or model behavior.', 'CPU and RSS cover the worker process only; child process resource usage is not sampled.', 'The fixture supplies native process boundaries without invoking a model client.'] };
await writeFile(join(out, 'sample.json'), JSON.stringify(sample, null, 2) + '\n');
return sample;
}
if (args.phase === 'steady') await measure(join(rootOut, 'warmup'));
const result = await measure(join(rootOut, 'measured'));
console.log(JSON.stringify(result));
