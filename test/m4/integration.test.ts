import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { review } from '../../examples/swarm-program/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { createModelGateway } from '../../src/gateway/index.js';
import { directoryProvider, processExecutor } from '../../src/process/index.js';
import { createHost } from '../../src/run/index.js';

const command = `
const lines = require('node:readline').createInterface({ input: process.stdin });
lines.once('line', line => {
  const { bindings, cause } = JSON.parse(line);
  console.log(JSON.stringify({ method: 'invoke', args: [
    bindings[0].medium, 'append', { topic: 'drafts', data: cause.value }, { requestId: 'draft' }
  ] }));
  lines.once('line', reply => process.exit(JSON.parse(reply).ok ? 0 : 1));
});`;

test('F08: the same review Program joins a process turn, gateway request and offline Analysis', async t => {
  const base = mkdtempSync(join(tmpdir(), 'swarm-integration-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'workspaces');
  const directory = join(base, 'runs');
  const provider = directoryProvider({ root });
  const calls: { key: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ key: String(req.headers['idempotency-key']), body: JSON.parse(body) });
    res.end(JSON.stringify({ status: 'completed', output: 'reviewed', usage: { total_tokens: 3 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const gateway = createModelGateway({
    routes: { local: { url: 'http://127.0.0.1:' + addr.port, model: 'loopback', reserveUnits: 5 } },
    maxConcurrent: 1, maxConcurrentPerRun: 1, maxQueued: 1, maxQueuedPerRun: 1,
    maxUnits: 5, maxUnitsPerRun: 5, maxOperations: 1, timeoutMs: 3_000,
  });
  t.after(() => gateway.close());
  const writer = processExecutor({ root, command: process.execPath, args: ['-e', command] });
  const reviewer = gateway.executor(async (port, model) => {
    if (port.cause.kind !== 'change') throw Error('Expected a Medium wake');
    const { wake } = port.cause;
    const [item] = (await port.changes(wake, { limit: 1 })).items;
    const { value } = await model.request('local', { input: item.data }, { requestId: 'review' });
    assert.deepEqual(value, { status: 'completed', output: 'reviewed', usage: { total_tokens: 3 } });
    await port.invoke(wake.source.medium, 'append', { topic: 'final', data: value }, { requestId: 'final' });
  });
  const host = createHost({
    directory, profiles: { writer: { provider, executor: writer }, reviewer: { provider, executor: reviewer } },
  });
  const handle = await host.start(review, { draft: 'from-process' }, {
    maxMembers: 2, maxActivations: 2, maxConcurrent: 1, maxQueue: 2,
    maxSubscriptions: 1, maxRedeliveries: 0, turnMs: 5_000, deadlineMs: 15_000,
  }, { requestId: 'integrated' });
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.execution, 'stopped');
  assert.equal(report.resources, 'released');

  // A fresh host without profiles can reopen the archive without re-execution.
  const archive = await createHost({ directory, profiles: {} }).reopenForReview(handle.run);
  const reader = openRecord(await archive.exportRecord());
  const { changeId, topic } = report.result as { changeId: string; topic: string };
  assert.equal(topic, 'final');
  // The Analysis export retains the change identity but discards the live cursor.
  assert.deepEqual(reader.report(), { ...report, result: { changeId } });
  assert.deepEqual(reader.verify(), { verdict: 'consistent', gaps: [] });
  const turns = [...reader.history({ kind: 'activation.dispatched' })];
  assert.equal(turns.length, 2);
  assert.equal([...reader.history({ kind: 'medium.committed' })].length, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { input: 'from-process', model: 'loopback', stream: false });
  const event = gateway.view.lookup(calls[0].key);
  assert.equal(event?.state, 'settled');
  assert.equal(event.runId, report.runId);
  assert.equal(event.agentId, turns[1].actorId);
  assert.equal(event.activationId, turns[1].subject?.id);
  assert.deepEqual(gateway.view.snapshot().totals, {
    running: 0, queued: 0, unknown: 0, peakHeld: 1, dispatched: 1, reservedUnits: 0, chargedUnits: 3, unmetered: 0,
  });
  const db = new DatabaseSync(join(root, 'leases.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT state, session, writer FROM leases').all();
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual({ ...row }, { state: 'released', session: null, writer: null });
  } finally {
    db.close();
  }
  assert.deepEqual(readdirSync(root), ['leases.sqlite']);
});
