import { serviceFromManifest } from '../src/core/services.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServiceTrace } from '../src/core/service-trace.js';
import { setup } from './fixtures/core-notes-service.js';

test('Bridge traces full Service requests and results with trusted identity and private timestamped storage', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'core-service-trace-'));
  const trace = createServiceTrace(outputDir, value => JSON.parse(JSON.stringify(value).replaceAll('sensitive-token', '[redacted]')));
  await trace.initialize();
  const { call } = await setup(t, { invoke({ input, caller }) { return { ...input, author: caller.agentId }; } }, { bridge: { traceService: row => trace.record(row) } });
  assert.equal((await call('put', { key: 'one', text: 'sensitive-token' }, { caller: { agentId: 'forged' } })).ok, true);
  assert.equal((await call('put', {})).error.code, 'SERVICE_INPUT_INVALID');
  await trace.flush();
  const text = await readFile(join(outputDir, 'service-calls.jsonl'), 'utf8');
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.seq), [1, 2, 3, 4]);
  assert.equal(rows[0].caller.agentId, 'agent-one');
  assert.equal(rows[0].input.text, '[redacted]');
  assert.equal(rows[1].output.author, 'agent-one');
  assert.equal(rows[3].error.code, 'SERVICE_INPUT_INVALID');
  assert.ok(rows.every(row => Number.isFinite(Date.parse(row.startedAt))));
  assert.ok(rows.filter(row => row.phase === 'settled').every(row => Number.isFinite(Date.parse(row.endedAt))));
  assert.equal(text.includes('sensitive-token'), false);
  assert.equal(text.includes('forged'), false);
  assert.equal((await stat(join(outputDir, 'service-calls.jsonl'))).mode & 0o777, 0o600);
});

test('Bridge gives repeated logical operations distinct paired call attempt identities', async t => {
  const traces = [];
  const evidence = [];
  const { call } = await setup(t, { invoke() { return null; } }, { bridge: {
    traceService: row => traces.push(row), recordService: row => evidence.push(row),
  } });
  await call('get', { key: 'one' });
  await call('get', { key: 'one' });
  const started = traces.filter(row => row.phase === 'started');
  const settled = traces.filter(row => row.phase === 'settled');
  assert.equal(started.length, 2);
  assert.equal(started[0].operation_id, started[1].operation_id);
  assert.equal(typeof started[0].attemptId, 'string');
  assert.notEqual(started[0].attemptId, started[1].attemptId);
  assert.deepEqual(settled.map(row => row.attemptId), started.map(row => row.attemptId));
  assert.ok(evidence.length >= 2);
  assert.ok(evidence.every(row => started.some(attempt => attempt.attemptId === row.attemptId)));
});

test('optional Service state hooks survive public adapter registration and expose bounded export failures', async () => {
  const { createInProcessAdapter, ServiceRegistry, snapshotServiceRegistry } = await import('../src/core/services.js');
  const { exportServiceStates } = await import('../src/core/service-trace.js');
  const { notesManifest } = await import('./fixtures/core-notes-service.js');
  const outputDir = await mkdtemp(join(tmpdir(), 'core-service-state-'));
  const services = new ServiceRegistry();
  services.register(...serviceFromManifest({ manifest: notesManifest(), adapter: createInProcessAdapter({ invoke() { return null; },
    exportState() { return { messages: [{ text: 'stored' }] }; } }) }));
  services.register(...serviceFromManifest({ manifest: notesManifest('waiting'), adapter: { invoke() { return null; },
    exportState({ signal }) { signal.addEventListener('abort', () => {}); return new Promise(() => {}); } } }));
  const results = await exportServiceStates(snapshotServiceRegistry(services), outputDir, value => value, 10);
  assert.deepEqual(JSON.parse(await readFile(results[0].path, 'utf8')).state, { messages: [{ text: 'stored' }] });
  assert.equal(results[1].error.code, 'SERVICE_TIMEOUT');
});

test('HTTP adapter host credentials remain available for trace redaction through frozen registry snapshots', async () => {
  const { createHttpJsonAdapter, ServiceRegistry, snapshotServiceRegistry, registerServicePrivateValues } = await import('../src/core/services.js');
  const { notesManifest } = await import('./fixtures/core-notes-service.js');
  const registry = new ServiceRegistry();
  const manifest = notesManifest(); manifest.endpoint = { transport: 'http-json', url: 'https://example.invalid' };
  registry.register(...serviceFromManifest({ manifest, adapter: createHttpJsonAdapter({ token: 'host-authentication-marker' }) }));
  const values = [];
  registerServicePrivateValues(snapshotServiceRegistry(registry), entries => values.push(...entries));
  assert.deepEqual(values, ['host-authentication-marker']);
});

test('Service exports persist a distinct observation index with provider capture facts and absent states', async () => {
  const { exportServiceStates } = await import('../src/core/service-trace.js');
  const { notesManifest } = await import('./fixtures/core-notes-service.js');
  const outputDir = await mkdtemp(join(tmpdir(), 'core-service-observation-'));
  const registrations = new Map([
    ['notes', { manifest: notesManifest(), adapter: { invoke: () => null,
      exportState: () => ({ entries: [{ text: 'confirmed' }] }),
      exportStateMetadata: () => ({ capturedAt: '2026-01-01T00:00:00Z', revision: 'board-7',
        presentation: { summary: [{ label: 'Entries', path: '/entries/length' }] } }),
    } }],
    ['plain', { manifest: notesManifest('plain'), adapter: { invoke: () => null } }],
  ]);
  const first = await exportServiceStates(registrations, outputDir, value => value);
  assert.equal(first[0].status, 'exported');
  assert.equal(first[1].status, 'not-provided');
  const observation = JSON.parse(await readFile(first[0].path!, 'utf8'));
  assert.equal(observation.metadata.capturedAt, '2026-01-01T00:00:00Z');
  assert.equal(observation.metadata.revision, 'board-7');
  assert.ok(Date.parse(observation.exportEndedAt) >= Date.parse(observation.exportStartedAt));
  assert.equal(Object.hasOwn(observation, 'at'), false);
  const second = await exportServiceStates(registrations, outputDir, value => value);
  assert.notEqual(first[0].path, second[0].path);
  const index = (await readFile(join(outputDir, 'service-states.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(index.length, 4);
  assert.ok(index[0].path.startsWith('service-state.notes.'));
  assert.equal(index[0].status, 'exported');
});


test('Service observation index failures remain bounded results without blocking cleanup', async t => {
  const { exportServiceStates } = await import('../src/core/service-trace.js');
  const { notesManifest } = await import('./fixtures/core-notes-service.js');
  const outputDir = await mkdtemp(join(tmpdir(), 'core-service-index-failure-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  await mkdir(join(outputDir, 'service-states.jsonl'));
  const registrations = new Map([['notes', { manifest: notesManifest(), adapter: {
    invoke: () => null, exportState: () => ({ entries: [] }),
  } }]]);
  const [result] = await exportServiceStates(registrations, outputDir, value => value);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.error, { code: 'SERVICE_STATE_INDEX_WRITE_FAILED',
    message: 'Service state observation index could not be saved' });
  assert.deepEqual(JSON.parse(await readFile(result.path!, 'utf8')).state, { entries: [] });
});
