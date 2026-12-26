import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkConfig, defaults, variants, type Fault } from './protocol.js';
import { inspect, summarize, verify, type Evaluation } from './report.js';
import { runSample } from './subjects.js';

const config = { ...defaults, readers: 3, changes: 17, permits: 2 };
const testMatrix = async (fault: Fault) => {
  const results = [];
  for (const variant of variants) {
    const sample = await runSample(config, variant, fault, 0);
    const result = inspect(config, sample);
    assert.deepEqual(result.failures, [], variant);
    results.push(result);
  }
  return results;
};

test('F01: slow broadcast, independent turns, grants and per-reader amplification', async () => {
  for (const r of await testMatrix('clean')) {
    assert.equal(r.peak, config.permits);
    assert.equal(r.durableResults, 51);
    assert.deepEqual(r.turnsByReader, [2, 2, 2]);
    assert.equal(r.ms.slowReaderDelay.n, 2);
    assert.equal(r.ms.commitToTurn.n, 51);
    assert.equal(r.duplicates + r.missingResults + r.unauthorized + r.overlap, 0);
    assert.ok(r.bytes.database > 0);
  }
});

test('F02: same request after a lost reply exposes a real duplicate only in the minimal case', async () => {
  const rows = await testMatrix('lost-reply');
  assert.deepEqual(rows.map(r => r.duplicates), [1, 0, 0, 0]);
  assert.deepEqual(rows.map(r => r.durableResults), [52, 51, 51, 51]);
});

test('F03: a failure before the first read costs one lost page or one bounded retry', async () => {
  const rows = await testMatrix('lost-turn');
  assert.deepEqual(rows.map(r => r.missedReads), [16, 0, 0, 0]);
  assert.deepEqual(rows.map(r => r.dispatches), [6, 7, 7, 7]);
  assert.deepEqual(rows.map(r => r.durableResults), [35, 51, 51, 51]);
});

test('F04: the same withdrawal barrier excludes the revoked reader without hiding a stale write', async () => {
  const rows = await testMatrix('revoked');
  assert.deepEqual(rows.map(r => r.unauthorized), [1, 0, 0, 0]);
  assert.deepEqual(rows.map(r => r.durableResults), [35, 34, 34, 34]);
  for (const r of rows) {
    assert.equal(r.withdrawnPairs, 17);
    assert.equal(r.eligiblePairs, 34);
    assert.equal(r.missedReads + r.missingResults, 0);
  }
});

test('F05: single-permit rotation and independent rejection of altered sink, resource and concurrency observations', async () => {
  const c = { ...config, readers: 4, permits: 1, changes: 33 };
  const s = await runSample(c, 'C-autonomous', 'clean', 0);
  const result = inspect(c, s);
  assert.deepEqual(result.failures, []);
  assert.equal(result.peak, 1);
  assert.equal(result.maxOtherStartsWhileReady, 3);
  assert.ok(s.archive?.reportedReleased);
  const altered = structuredClone(s);
  altered.leases.released.pop();
  altered.rows[1] = { ...altered.rows[0] };
  altered.turns[1].start = altered.turns[0].start;
  const damaged = inspect(c, altered);
  assert.equal(damaged.duplicates, 1);
  assert.equal(damaged.missingResults, 1);
  assert.ok(damaged.failures.includes('overlap or permit overflow'));
  assert.ok(damaged.failures.includes('resource inventory'));
  assert.ok(inspect({ ...c, permits: 2 }, s).failures.includes('unequal configuration'));
});

test('F06: CLI matrix, offline verification, incomplete evidence and bounded inputs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'm4-eval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
  });
  const run = invoke('--changes', '3', '--readers', '2', '--permits', '1', '--slow-ms', '0', '--trials', '2');
  assert.equal(run.status, 0, run.stderr);
  const report: Evaluation = JSON.parse(run.stdout);
  assert.equal(report.samples.length, 32);
  assert.equal(verify(report).valid, true);
  const path = join(dir, 'sample.json');
  writeFileSync(path, run.stdout);
  const offline = invoke('--verify', path);
  assert.equal(offline.status, 0, offline.stderr);
  assert.deepEqual(JSON.parse(offline.stdout), report.summary);
  assert.throws(() => summarize(report.config, report.samples.slice(1)), /Incomplete/);
  assert.throws(() => summarize(report.config, [...report.samples, report.samples[0]]), /repeated/);
  // Keep the totals and values plausible, changing only the identity of the
  // abnormal row. Both of these edits previously passed the offline verifier.
  for (const fault of ['lost-reply', 'revoked']) {
    const edited = structuredClone(report);
    const s = edited.samples.find(s => s.variant === 'A-message' && s.fault === fault)!;
    const row = s.rows.find(r => r.reader === 0 && r.item === 0)!;
    Object.assign(row, fault === 'lost-reply' ? { reader: 1, item: 2, value: 6 } : { item: 2, value: 3 });
    assert.ok(inspect(edited.config, s).failures.includes('durable rows differ from attempted keys'));
    assert.throws(() => verify(edited), /Summary differs/);
    edited.summary = summarize(edited.config, edited.samples);
    assert.equal(verify(edited).valid, false);
    writeFileSync(path, JSON.stringify(edited));
    assert.equal(invoke('--verify', path).status, 1);
  }
  const missing = structuredClone(report);
  Reflect.deleteProperty(missing, 'provenance');
  assert.throws(() => verify(missing), /provenance/);
  writeFileSync(path, JSON.stringify(missing));
  assert.equal(invoke('--verify', path).status, 1);
  for (const change of [
    { node: '' }, { platform: '' }, { dirty: 'false' }, { commit: 'unknown' },
    { startedAt: 'not a date' }, { endedAt: '1970-01-01T00:00:00.000Z' },
  ]) {
    const edited = structuredClone(report);
    Object.assign(edited.provenance, change);
    assert.throws(() => verify(edited), /provenance/);
  }
  const copied = structuredClone(report);
  const target = copied.samples.findIndex(s => s.trial === 1 && s.fault === 'clean' && s.variant === 'A-message');
  copied.samples[target] = { ...copied.samples[0], trial: 1 };
  assert.throws(() => verify(copied), /Reused trial/);
  const reordered = structuredClone(report);
  reordered.samples.reverse();
  reordered.summary.results.reverse();
  assert.throws(() => verify(reordered), /condition order/);
  const slow = structuredClone(report.samples[0]);
  slow.config.slowMs = 100;
  slow.turns.find(t => t.reader === 1)!.delayMs = 0.001;
  assert.ok(inspect(slow.config, slow).failures.includes('delay evidence'));
  report.summary.results[0].dispatches++;
  writeFileSync(path, JSON.stringify(report));
  assert.equal(invoke('--verify', path).status, 1);
  assert.equal(invoke('--permits', '0').status, 1);
  assert.throws(() => checkConfig({ ...defaults, readers: 32, changes: 512 }), /4096/);
});
