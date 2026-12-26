import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { scriptExecutor } from '../../src/adapters/index.js';
import { openRecord } from '../../src/analysis/index.js';
import type { Agent, AgentPort, Activation } from '../../src/build/index.js';
import { createHost } from '../../src/run/index.js';
import { codexExecutor, directoryProvider, processExecutor } from '../../src/process/index.js';
import { board, limits, producer, req } from './fixture.js';

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'anyswarm-process-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}
const a: Agent = { kind: 'agent', id: 'agent', run: 'run', generation: 1 };
const x: Activation = { ...a, id: 'turn', kind: 'activation' };
const alloc = req('allocate');
const signal = new AbortController().signal;
const port = {
  self: a, activation: x, cause: { kind: 'start', value: 'work' }, async bindings() { return []; },
} as unknown as AgentPort;

async function until(condition: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!await condition()) {
    if (Date.now() > deadline) assert.fail('Observation timed out');
    await pause(15);
  }
}

test('L01: the exact lease survives a new Provider and fences other allocations and deployments', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const lease = await p.allocate(a, alloc, signal);
  const q = directoryProvider({ root });
  assert.deepEqual(await q.find(a, alloc), [lease]);
  assert.deepEqual(await q.allocate(a, alloc, signal), lease);
  await assert.rejects(q.allocate(a, req('different'), signal), { code: 'CONFLICT' });
  assert.equal(await q.find(a, req('different')), 'unknown');
  assert.equal(await q.release({ ...lease, generation: 3 }, req('delete')), 'unknown');
  const foreign = directoryProvider({ root: temporary(t) });
  assert.equal(await foreign.release(lease, req('delete')), 'unknown');
  const work = q.workspace(lease);
  assert.ok(existsSync(work));
  assert.equal(await q.release(lease, req('release')), 'released');
  assert.equal(await p.release(lease, req('repeated')), 'released');
  assert.deepEqual(await p.find(a, alloc), []);
  assert.ok(!existsSync(work));
  await assert.rejects(q.allocate(a, alloc, signal), { code: 'CONFLICT' });
});

test('L02: replacing the directory cannot redirect cleanup or turn missing evidence into success', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const lease = await p.allocate(a, alloc, signal);
  const workspace = p.workspace(lease);
  const other = temporary(t);
  writeFileSync(join(other, 'untouched'), '1');
  renameSync(workspace, workspace + '.moved');
  symlinkSync(other, workspace);
  assert.equal(await p.release(lease, req('release')), 'unknown');
  assert.equal(await p.find(a, alloc), 'unknown');
  assert.equal(readFileSync(join(other, 'untouched'), 'utf8'), '1');
  rmSync(workspace);
  renameSync(workspace + '.moved', workspace);
  assert.equal(await p.release(lease, req('retry')), 'released');
});

test('L03: a script and a real child run the same Program with one scoped publication', async t => {
  const root = temporary(t);
  const provider = directoryProvider({ root });
  const prior = process.env.ANYSWARM_PRIVATE_SENTINEL;
  process.env.ANYSWARM_PRIVATE_SENTINEL = 'do not inherit';
  t.after(() => {
    if (prior === undefined) delete process.env.ANYSWARM_PRIVATE_SENTINEL;
    else process.env.ANYSWARM_PRIVATE_SENTINEL = prior;
  });
  const real = processExecutor({
    root, command: process.execPath, args: ['-e', `
      let step = 0;
      const send = (method, args) => console.log(JSON.stringify({method, args}));
      let b;
      require('node:readline').createInterface({input: process.stdin}).on('line', raw => {
        const msg = JSON.parse(raw);
        if (step++ === 0) {
          if (msg.cause.value !== 'work' || process.env.ANYSWARM_PRIVATE_SENTINEL) process.exit(1);
          b = msg.bindings[0].medium;
          send('stop', [msg.self, {requestId:'admin'}]);
        } else if (step === 2 && !msg.ok && msg.code === 'INVALID') {
          send('invoke', [b,'privateWrite',{topic:'private',data:'bad'},{requestId:'denied'}]);
        } else if (step === 3 && !msg.ok && msg.code === 'DENIED') {
          send('invoke', [b,'append',{topic:'out',data:'result'},{requestId:'post'}]);
        } else process.exit(1);
      });
    `],
  });
  const script = scriptExecutor(async p => {
    const [binding] = await p.bindings();
    await p.invoke(binding.medium, 'append', { topic: 'out', data: 'result' }, req('post'));
  });
  for (const executor of [script, real]) {
    const writes: string[] = [];
    const host = createHost({ profiles: { worker: { provider, executor } }, managed: { board: board('result', writes) } });
    const handle = await host.start(producer, 'work', limits, req('run'));
    const result = await handle.result();
    assert.equal(result.outcome, 'completed');
    assert.equal(result.execution, 'stopped');
    assert.equal(result.resources, 'released');
    assert.equal(writes.length, 1);
    const record = openRecord(await handle.exportRecord());
    assert.equal(record.verify().verdict, 'consistent');
    assert.deepEqual([...record.history({ kind: 'medium.committed' })].map(f => f.operationId), writes);
    assert.deepEqual(readdirSync(root).filter(s => !s.startsWith('leases.sqlite')), []);
  }
});

async function closedTurn(root: string, code: string, options = {}) {
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const e = processExecutor({ root, command: process.execPath, args: ['-e', code], ...options });
  await e.open(a, l);
  const done = Promise.withResolvers<string>();
  assert.equal(await e.dispatch(x, a, port.cause, port, signal, done.resolve), 'accepted');
  await until(async () => (await e.status(x)) !== 'busy');
  const state = await e.status(x);
  assert.ok(state === 'failed' || state === 'settled');
  assert.equal(await done.promise, state);
  assert.equal(await e.stop(a, req('stop')), 'stopped');
  assert.equal(await p.release(l, req('release')), 'released');
  return state;
}

test('L04: protocol limits stop a flooding command without exposing private output', async t => {
  for (const code of [
    "process.stdout.write('x'.repeat(8193));setInterval(()=>{},500)",
    "process.stderr.write('x'.repeat(8193));setInterval(()=>{},500)",
    "process.stdout.write('truncated')",
    "process.stdout.write(Buffer.from([255,10]))",
    "console.log('{}');console.log('{}')",
  ]) {
    assert.equal(await closedTurn(temporary(t), code, { maxBytes: 8192, maxCalls: 1 }), 'failed');
  }
});

// The grandchild deliberately creates its own session and ignores SIGTERM.
// If the entire harness fails, both commands still have an independent finite lifetime.
const descendant = `process.on('SIGTERM', () => {});
require('fs').writeFileSync('descendant.pid',String(process.pid));setTimeout(()=>{},15000)`;
const persistent = `
  process.on('SIGTERM', () => {});
  require('fs').writeFileSync('parent.pid',String(process.pid));
  require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {
    detached: true, stdio: 'ignore'
  });
  setTimeout(()=>{},15000);
`;

async function pids(dir: string) {
  await until(() => existsSync(join(dir, 'descendant.pid')));
  const list = ['parent', 'descendant'].map(name => Number(readFileSync(join(dir, name + '.pid'), 'utf8')));
  assert.ok(list.every(id => id > 1 && existsSync('/proc/' + id)));
  return list;
}

test('L05: stop waits for an ignoring child and its detached descendant to be reaped', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const e = processExecutor({ root, command: process.execPath, args: ['-e', persistent], graceMs: 30 });
  await e.open(a, l);
  assert.equal(await e.dispatch(x, a, port.cause, port, signal), 'accepted');
  const ids = await pids(p.workspace(l));
  assert.equal(await p.release(l, req('early')), 'unknown');
  assert.equal(await p.stopWriters(a, l), 'unknown');
  assert.equal(await e.stop(a, req('stop')), 'stopped');
  assert.ok(ids.every(id => !existsSync('/proc/' + id)));
  assert.equal(await p.release(l, req('release')), 'released');
});

test('L06: a killed host loses its writer, then a fresh deployment client can safely continue', async t => {
  const root = temporary(t);
  const host = spawn(process.execPath, ['--input-type=module', '-e', `
    import {directoryProvider, processExecutor} from ${JSON.stringify(new URL('../../src/process/index.js', import.meta.url).href)};
    const root = ${JSON.stringify(root)}, agent = ${JSON.stringify(a)}, x = ${JSON.stringify(x)};
    const p = directoryProvider({root});
    const signal = new AbortController().signal;
    const l = await p.allocate(agent, ${JSON.stringify(alloc)}, signal);
    const e = processExecutor({ root, command: process.execPath, args: ['-e', ${JSON.stringify(persistent)}], graceMs: 40 });
    await e.open(agent, l);
    const port = {self:agent, activation:x, bindings: async()=>[]};
    await e.dispatch(x, agent, {kind:'start',value:''}, port, signal);
  `], { stdio: 'ignore' });
  t.after(() => { if (host.exitCode === null && !host.signalCode) host.kill('SIGKILL'); });
  const p = directoryProvider({ root });
  await until(async () => (await p.find(a, alloc)).length === 1);
  const found = await p.find(a, alloc);
  assert.notEqual(found, 'unknown');
  if (found === 'unknown') throw Error();
  const l = found[0];
  const ids = await pids(p.workspace(l));
  const e = processExecutor({ root, command: process.execPath, args: ['-e', 'process.exit(0)'] });
  await assert.rejects(e.open(a, l), { code: 'CONFLICT' });
  const exit = once(host, 'exit');
  host.kill('SIGKILL');
  await exit;
  const cold = directoryProvider({ root });
  assert.equal(cold.deployment, l.deployment);
  await until(async () => (await cold.stopWriters(a, l)) === 'stopped');
  assert.ok(ids.every(id => !existsSync('/proc/' + id)));
  await e.open(a, l);
  const next = { ...x, id: 'next' };
  assert.equal(await e.dispatch(next, a, port.cause, { ...port, activation: next }, signal), 'accepted');
  await until(async () => (await e.status(next)) === 'settled');
  assert.equal(await e.stop(a, req('stop')), 'stopped');
  assert.equal(await cold.release(l, req('release')), 'released');
});

test('L07: an unverifiable writer prevents release and new execution, including after restart', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const db = new DatabaseSync(join(root, 'leases.sqlite'));
  db.prepare("UPDATE leases SET session='old', writer='no-receipt' WHERE resource=?").run(l.resourceKey);
  db.close();
  const cold = directoryProvider({ root });
  assert.equal(await cold.stopWriters(a, l), 'unknown');
  assert.equal(await cold.release(l, req('release')), 'unknown');
  await assert.rejects(processExecutor({ root, command: process.execPath }).open(a, l), { code: 'CONFLICT' });
  assert.ok(existsSync(cold.workspace(l)));
});

test('L08: the Codex adapter pins read-only flags, output shape and destination independently of the model', async t => {
  for (const [output, expected] of [
    ['{"value":"SWARM_OK"}', 'completed'],
    ['{"value":"SWARM_OK","method":"stop"}', 'failed'],
    ['not-json', 'failed'],
  ] as const) {
    const root = temporary(t);
    const binary = join(root, 'codex');
    writeFileSync(binary, '#!' + process.execPath + '\n' + `
      const args = process.argv.slice(2);
      if (args[0] !== 'exec' || args[args.indexOf('--sandbox')+1] !== 'read-only' ||
        !args.includes('--ephemeral') || !args.includes('--output-schema') ||
        args.at(-1) !== '-' || args.includes('private input') || process.env.OPENAI_API_KEY) process.exit(5);
      let text = '';
      process.stdin.setEncoding('utf8').on('data', d=>text+=d).on('end', () => {
        if (text !== 'private input') process.exit(6);
        console.log(${JSON.stringify(output)});
      });
    `, { mode: 0o700 });
    const writes: string[] = [];
    const executor = codexExecutor({ root, binary, medium: 'board', topic: 'out' });
    const host = createHost({
      profiles: { worker: { provider: directoryProvider({ root }), executor } },
      managed: { board: board('SWARM_OK', writes) },
    });
    const handle = await host.start(producer, 'private input', limits, req('run'));
    const report = await handle.result();
    assert.equal(report.outcome, expected);
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    assert.equal(writes.length, expected === 'completed' ? 1 : 0);
    assert.doesNotMatch(new TextDecoder().decode(await handle.exportRecord()), /private input|SWARM_OK/);
  }
});

test('L09: a stale session cannot regain permission after a cold stop and reopen', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const options = { root, command: process.execPath, args: ['-e', "require('fs').writeFileSync('stale', 'bad')"] };
  const stale = processExecutor(options);
  const fresh = processExecutor(options);
  await stale.open(a, l);
  assert.equal(await p.stopWriters(a, l), 'stopped');
  await fresh.open(a, l);
  assert.equal(await stale.dispatch(x, a, port.cause, port, signal), 'rejected');
  assert.equal(await stale.stop(a, req('stale')), 'unknown');
  assert.equal(await p.release(l, req('wrong')), 'unknown');
  assert.ok(!existsSync(join(p.workspace(l), 'stale')));
  assert.equal(await fresh.stop(a, req('fresh')), 'stopped');
  assert.equal(await p.release(l, req('cleanup')), 'released');
});

test('L10: a stop timeout cannot free a live lease and late requests cannot enter a port', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const cwd = p.workspace(l);
  let calls = 0;
  const worker = processExecutor({
    root, command: process.execPath, graceMs: 250, stopMs: 1,
    args: ['-e', `
      const fs = require('fs');
      process.on('SIGTERM', () => {
        console.log(JSON.stringify({method:'invoke',args:[]}));
        fs.writeFileSync('late', 'attempted');
      });
      fs.writeFileSync('ready', 'yes');
      setTimeout(()=>{},15000);
    `],
  });
  const scoped: AgentPort = {
    ...port, async invoke() {
      calls++;
      return { operationId: 'unexpected', value: null, effect: 'none' };
    },
  };
  await worker.open(a, l);
  assert.equal(await worker.dispatch(x, a, scoped.cause, scoped, signal), 'accepted');
  await until(() => existsSync(join(cwd, 'ready')));
  assert.equal(await worker.interrupt(x, req('interrupt')), 'unknown');
  assert.equal(await p.release(l, req('early')), 'unknown');
  await until(async () => (await worker.status(x)) === 'failed');
  assert.ok(existsSync(join(cwd, 'late')));
  assert.equal(calls, 0);
  assert.equal(await worker.stop(a, req('stop')), 'stopped');
  assert.equal(await p.release(l, req('release')), 'released');
});

test('L07: stop can recheck a transiently unreadable writer without rerunning a turn', async t => {
  const root = temporary(t);
  const p = directoryProvider({ root });
  const l = await p.allocate(a, alloc, signal);
  const e = processExecutor({ root, command: process.execPath });
  await e.open(a, l);
  const db = new DatabaseSync(join(root, 'leases.sqlite'));
  try {
    const scoped: AgentPort = { ...port, async bindings() {
      db.exec('BEGIN IMMEDIATE');
      throw Error('lost reply');
    } };
    assert.equal(await e.dispatch(x, a, port.cause, scoped, signal), 'accepted');
    await until(async () => (await e.status(x)) === 'unknown');
  } finally {
    db.close();
  }
  assert.equal(await e.stop(a, req('stop')), 'stopped');
  assert.equal(await p.release(l, req('cleanup')), 'released');
});
