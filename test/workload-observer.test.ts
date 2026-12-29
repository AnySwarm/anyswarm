import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = pathToFileURL(resolve('benchmarks/workload/observer/collector.mjs')).href;
const { createCollector, verifyCapture } = await import(modulePath);

test('bounded collector retains identities and makes overflow explicit without retaining business content', () => {
  let now = 10n;
  const collector = createCollector({ capacity: 2, clock: () => now++ });
  collector.emit({ kind: 'native.queued', agent: 'a1', activation: 't1', call: 'c1', op: 'list', body: 'PRIVATE_SENTINEL', apiKey: 'SECRET' });
  collector.emit({ kind: 'native.begin', agent: 'a1', activation: 't1', call: 'c1', op: 'list' });
  collector.emit({ kind: 'native.return', agent: 'a1', activation: 't1', call: 'c1', op: 'list' });
  const result = collector.close();
  assert.deepEqual(result.events.map((x: { seq: number }) => x.seq), [1, 2]);
  assert.deepEqual(result.gaps, [{ first: 3, last: 3, reason: 'buffer-capacity' }]);
  assert.equal(result.attempted, 3);
  assert.equal(result.dropped, 1);
  assert.equal(result.flushed, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|SECRET|apiKey|body/);
  assert.equal(verifyCapture(result).status, 'COVERAGE_GAP');
  assert.throws(() => collector.emit({ kind: 'native.queued' }), /closed/);
});

test('the capture verifier distrusts a stale success flag and a truncated flush', () => {
  const collector = createCollector({ clock: () => 11n });
  collector.emit({ kind: 'native.queued', agent: 'a1', activation: 't1', call: 'c1', op: 'list' });
  collector.emit({ kind: 'native.return', agent: 'a1', activation: 't1', call: 'c1', op: 'list' });
  const capture = collector.close();
  assert.equal(verifyCapture(capture).status, 'PASS');
  const altered = structuredClone(capture);
  altered.events[0].op = 'write';
  altered.status = 'PASS';
  assert.equal(verifyCapture(altered).status, 'COVERAGE_GAP');
  assert.ok(verifyCapture(altered).reasons.includes('digest'));
  const truncated = { ...capture, flushed: false };
  assert.ok(verifyCapture(truncated).reasons.includes('incomplete-flush'));
});

test('an observer comparison rejects a changed recipient, work count, outcome and lost evidence', async () => {
  const modulePath = pathToFileURL(resolve('benchmarks/workload/observer/compare.mjs')).href;
  const { sameWork } = await import(modulePath);
  const base = { program: 'T', calls: 2, protocol: [['reader', 'c1', 'team_send'], ['writer', 'c1', 'team_checkpoint']], recordKinds: { 'medium.read': 1 }, verdict: { value: 625 }, terminal: { outcome: 'cancelled', resources: 'released' }, leases: { active: 0 }, capture: { dropped: 0 }, modelRequests: 0 };
  assert.equal(sameWork(base, structuredClone(base)).status, 'MATCH');
  for (const replacement of [
    { calls: 1 },
    { protocol: [['lead', 'c1', 'team_send'], ['writer', 'c1', 'team_checkpoint']] },
    { verdict: { value: 0 } },
    { terminal: { outcome: 'failed', resources: 'released' } },
    { capture: { dropped: 1 } },
    { modelRequests: 1 },
  ]) assert.equal(sameWork(base, { ...base, ...replacement }).status, 'DIVERGED');
});

test('an out-of-order monotonic source cannot establish elapsed time', () => {
  let now = 20n;
  const collector = createCollector({ clock: () => now-- });
  collector.emit({ kind: 'native.queued' });
  collector.emit({ kind: 'native.return' });
  assert.ok(verifyCapture(collector.close()).reasons.includes('clock-order'));
});
