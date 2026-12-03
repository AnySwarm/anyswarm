import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('the static viewer serves the recorded handoff alongside the labeled test fixture', async () => {
  const bundle = JSON.parse(await readFile(new URL('../public/trace-demo/demo-data.json', import.meta.url), 'utf8'));
  const recorded = JSON.parse(await readFile(new URL('../trace-replays/p-limit-handoff.json', import.meta.url), 'utf8'));
  const runId = 'p-limit-handoff';
  assert.equal(bundle.runs[0].id, 'release-notes');
  assert.match(bundle.runs[0].label, /test fixture/i);
  assert.deepEqual(bundle.runs.find(run => run.id === runId), recorded.runs[0]);
  for (const key of ['summaries', 'events', 'records', 'files']) {
    assert.deepEqual(bundle[key][runId], recorded[key][runId]);
  }

  const summary = bundle.summaries[runId];
  assert.deepEqual(summary.agents.map(agent => agent.label).sort(), ['/root', '/root/public_api', '/root/scheduler_tests']);
  assert.equal(summary.spans.filter(span => span.kind === 'model').length, 28);
  assert.deepEqual(summary.activityCounts, { input: 7, model: 28, service: 20, tool: 46 });
  assert.equal(summary.verification.acceptance.status, 'not-run');
  assert.equal(summary.cleanup, 'complete');

  const records = bundle.records[runId];
  for (const span of [...summary.spans, ...summary.points]) {
    assert.ok(span.evidenceIds.every(id => Object.hasOwn(records, id)));
  }
  const targets = Object.values(records)
    .filter(({ record }) => record?.operation === 'send_message' && record?.phase === 'settled')
    .map(({ record }) => record.target);
  for (const child of ['/root/public_api', '/root/scheduler_tests']) {
    assert.ok(targets.includes(child));
  }
  const publicRecordKeys = new Set(['type', 'phase', 'state', 'seq', 'operation', 'request_outcome', 'target', 'deliveryStatus']);
  for (const detail of Object.values(records)) {
    assert.ok(Object.keys(detail.record ?? {}).every(key => publicRecordKeys.has(key)));
    assert.equal(detail.event.source, undefined);
  }

  const sha256 = '720a3bf57d9df892437455b107872075ed2a706952fa719fdb47ce45cf967b88';
  assert.deepEqual(Object.keys(bundle.files[runId]), ['report.md']);
  const file = bundle.files[runId]['report.md'];
  assert.equal(Buffer.byteLength(file.text), 12_093);
  assert.equal(file.identity, `sha256:${sha256}`);
  assert.equal(createHash('sha256').update(file.text).digest('hex'), sha256);
});
