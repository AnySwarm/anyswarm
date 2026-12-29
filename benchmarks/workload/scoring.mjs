// Recompute the existing ProgramBench roster from archived per-test results.
// No scorer process, archive extraction or execution of a historical submission.
import { isDeepStrictEqual as same } from 'node:util';
import assert from 'node:assert/strict';

function tally(files, digests, prefix, roster) {
  const get = (n) => files[prefix + n];
  const saved = get('receipt-integrity.json').artifacts;
  for (const n of [
    'evaluation-raw.json',
    'report.json',
    'submission.tar.gz',
    'business-records.json',
    'source-inventory.json',
  ]) {
    assert(digests[prefix + n] && saved[n] === digests[prefix + n]);
  }
  const raw = get('evaluation-raw.json'),
    report = get('report.json'),
    inv = get('source-inventory.json');
  assert(inv.inventory && typeof inv.inventory === 'object' && !Array.isArray(inv.inventory));
  const sourceFiles = Object.keys(inv.inventory).length;
  assert.equal(inv.files, sourceFiles);
  assert(report.source.sha256 === inv.sha256 && inv.sha256 === digests[prefix + 'submission.tar.gz']);
  assert(
    report.inputs.testsSha256 === digests['roster.json'] &&
      report.official.rawSha256 === digests[prefix + 'evaluation-raw.json'],
  );
  const required = new Set(),
    omitted = new Set(),
    seen = new Set();
  for (const [branch, group] of Object.entries(roster.branches)) {
    if (group.ignored) continue;
    for (const name of group.tests) required.add(branch + '/' + name);
    for (const item of group.ignored_tests ?? []) omitted.add(branch + '/' + item.name);
  }
  const scores = {};
  for (const row of raw.test_results ?? []) {
    const id = row.branch + '/' + row.name;
    assert(required.has(id) && !seen.has(id));
    seen.add(id);
    assert(['failure', 'passed', 'skipped', 'error', 'system_error', 'not_run'].includes(row.status));
    if (!omitted.has(id)) scores[row.status] = (scores[row.status] ?? 0) + 1;
  }
  const total = [...required].filter((x) => !omitted.has(x)).length;
  assert(total === report.official.denominator);
  assert((scores.passed ?? 0) === report.official.passed);
  return {
    total,
    passed: scores.passed ?? 0,
    roster: required.size,
    returned: seen.size,
    scores,
    missing: required.size - seen.size,
    sourceFiles,
  };
}
export function assess({ program, files, digests }) {
  if (!files['roster.json'] || !files['review/binding.json'] || !files['review/assessment/report.json'])
    return { status: 'INCONCLUSIVE' };
  try {
    const binding = files['review/binding.json'],
      delivery = files['delivery.json'];
    assert.equal(binding.id, program);
    assert.equal(binding.head, program === 'A' ? delivery.run.frozen.head : delivery.head);
    const first = tally(files, digests, 'review/assessment/', files['roster.json']);
    let last = first;
    if (program === 'L' && files['assessment/report.json']) {
      assert.equal(
        digests['review/assessment/submission.tar.gz'],
        '1365ee82fd89b870cdd0a3772f2db57a672bd44e13db7ce2952b02d606e2aec5',
      );
      assert(
        same(
          files['review/assessment/source-inventory.json'].inventory,
          files['assessment/source-inventory.json'].inventory,
        ),
      );
      last = tally(files, digests, 'assessment/', files['roster.json']);
    }
    return {
      status: last.missing || last.scores.not_run ? 'INCONCLUSIVE' : 'MATCH',
      first,
      assessment: last,
      rescoreSameFiles: first !== last,
      executedHistoricalCode: false,
      releaseRecorded: files['review/assessment/report.json'].resourcesReleased === true,
    };
  } catch {
    return { status: 'MISMATCH' };
  }
}
