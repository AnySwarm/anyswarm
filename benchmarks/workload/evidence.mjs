import { createHash } from 'node:crypto';
import { openSync, closeSync, constants, fstatSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import assert from 'node:assert/strict';

export const sha = (b) => createHash('sha256').update(b).digest('hex');
const json = (n) => JSON.parse(readFileSync(new URL(n, import.meta.url)));
export const plan = json('plan.json');
const pins = json('pins.json');
const history = plan.history;
const disclosed = {
  B: '3 originals, 2/4 combinations, no subscriptions, no successful settlement.',
  T: '3 tasks complete, direct delivery witnessed and 7/7 command checks.',
  S: '8 publications, 3 peer visitors who also cited.',
  R: 'Concurrent investigators, no observed source overlap. 1 supported, 4 unverified.',
  G: 'Two waves, 19/19 rebuild, 11/19 without parser. One outstanding lock.',
  A: 'First retirement at 979.897 s after opening, cutoff 900 s. One unresolved send.',
  L: '128 refused posts, no mention wake. 36 accepted pushes, 3/4 finals.',
};
export function inventory(catalog = plan) {
  assert.deepEqual(catalog, plan);
  const runs = history.arms.map(
    ({ id: program, exp: expId, client, seats, minutes, attempts, complete }) => ({
      program,
      expId,
      cohort: '414',
      traffic: 'historical',
      commit: history.commit,
      archiveSha256: history.archiveSha256,
      ...pins[program],
      client,
      version: history.clientVersions[client],
      seats,
      minutes,
      attempts,
      complete,
      environment: 'docker-29.8.2',
      node: '24.21.0',
      git: '2.53.0',
      sdk: '0.7.0',
      model: 'gpt-6.1-sol',
      effort: 'medium',
      seedCommitment: null,
      disclosure: disclosed[program],
      availability: 'public-only',
    }),
  );
  return {
    schema: 1,
    design: '606a04da8396744605275d0ca3fc0a8042cd5ccb',
    registration: history.registration,
    results: history.results,
    runs,
    excluded: [
      ...history.sourceControls.map((c) => ({ ...c, reason: 'upstream' })),
      { cohort: '412', reason: 'different SDK and policy' },
      { cohort: '417', reason: 'controlled' },
      { cohort: '418', reason: 'correctness and stress' },
    ],
  };
}

const rosterPins = {
  L: 'da64642dc6af8f25e4635492df71edb30c747cc4ce5e963823165cb3a2fa133b',
  A: 'b8266d4f63b3698b29bb9174c39325fb2a2ae055142ceb777659a447056822d4',
};
const allowed = new Set([
  'tree/parser.mjs',
  'tree/lexer.mjs',
  'tree/codegen.mjs',
  'tree/compile.mjs',
  'roster.json',
  'admission.json',
  'delivery.json',
  'receipt.json',
  'run.json',
  'provider.jsonl',
  'native.jsonl',
  'check.json',
  'deployment-result.json',
  'run/live-result.json',
  'provider-receipts.jsonl',
  'operations.jsonl',
  'clock.jsonl',
  'clones.jsonl',
  'contract.json',
  'team/team-state.json',
  'tests.json',
  'independent.json',
  'rebuild.json',
  'review/binding.json',
  'run/deadline-submission.tar.gz',
  'seal.json',
  'sample.json',
  'trace.jsonl',
  'review/assessment/source-inventory.json',
  'review/assessment/receipt-integrity.json',
  'review/assessment/report.json',
  'review/assessment/evaluation-raw.json',
  'review/assessment/submission.tar.gz',
  'review/assessment/business-records.json',
  'assessment/source-inventory.json',
  'assessment/receipt-integrity.json',
  'assessment/report.json',
  'assessment/evaluation-raw.json',
  'assessment/submission.tar.gz',
  'assessment/business-records.json',
]);
// Never follow paths inside the data. The operator selects each root and relative name.
function read(root, name) {
  assert(isAbsolute(root) && resolve(root) === root && realpathSync(root) === root);
  const path = join(root, name);
  try {
    if (realpathSync(path) !== path) throw Error('link');
    const stat = lstatSync(path);
    assert(stat.isFile() && stat.nlink === 1 && stat.size <= 128 * 1024 * 1024);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const f = fstatSync(fd);
      assert(f.isFile() && stat.ino === f.ino && stat.dev === f.dev);
      const bytes = readFileSync(fd);
      assert.equal(bytes.length, f.size);
      return bytes;
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      try {
        lstatSync(path);
      } catch (missing) {
        if (missing.code === 'ENOENT') return null;
      }
    }
    throw error;
  }
}
export function snapshot(manifest) {
  assert.equal(manifest.schema, 1);
  assert(Array.isArray(manifest.runs));
  const seen = new Set();
  return manifest.runs.map((row) => {
    const {
      expId,
      program,
      cohort,
      commit,
      archiveSha256,
      planSha256,
      checkerRevision = null,
      fileAllowlist,
      expectedDigests = {},
    } = row;
    assert(typeof expId === 'string' && expId.length > 0 && !seen.has(expId));
    seen.add(expId);
    assert(Array.isArray(fileAllowlist) && new Set(fileAllowlist).size === fileAllowlist.length);
    const entries = fileAllowlist.map((name) => {
      assert(allowed.has(name) && name !== 'roster.json');
      const buf = read(row.privateRoot, name);
      const expected = expectedDigests[name] ?? null;
      assert(expected === null || /^[a-f0-9]{64}$/.test(expected));
      return { name, expected, bytes: buf?.toString('base64') ?? null };
    });
    if (row.rosterRoot) {
      assert(Object.hasOwn(rosterPins, program));
      entries.push({
        name: 'roster.json',
        bytes: read(row.rosterRoot, 'tests.json')?.toString('base64') ?? null,
        expected: rosterPins[program],
      });
    }
    let assessment = null;
    if (row.assessment) {
      assert(program === 'L' && row.assessment.expId === 'EXP-20261228-17' && !row.assessment.assessment);
      assessment = snapshot({
        schema: 1,
        runs: [{ ...row.assessment, program, cohort, traffic: 'rescore' }],
      })[0];
    }
    return {
      expId,
      program,
      cohort,
      commit,
      archiveSha256,
      planSha256,
      checkerRevision,
      traffic: row.traffic ?? 'historical',
      entries,
      assessment,
    };
  });
}
function unpack(entries) {
  const files = {},
    integrity = {},
    digests = {},
    gaps = [];
  assert.equal(entries.length, new Set(entries.map((x) => x.name)).size);
  for (const { name, bytes, expected } of entries) {
    assert(allowed.has(name));
    if (bytes === null) {
      integrity[name] = 'missing';
      gaps.push('missing ' + name);
      continue;
    }
    const b = Buffer.from(bytes, 'base64');
    digests[name] = sha(b);
    if (expected && expected !== digests[name]) {
      integrity[name] = 'mismatch';
      continue;
    }
    integrity[name] = 'local_digest_only';
    if (name.endsWith('.gz') || name.endsWith('.mjs')) {
      files[name] = b;
      continue;
    }
    if (name.endsWith('.jsonl')) {
      const lines = b.toString().split('\n');
      files[name] = [];
      for (const [index, line] of lines.entries()) {
        if (!line && index === lines.length - 1) continue;
        try {
          files[name].push(JSON.parse(line));
        } catch {
          gaps.push('incomplete prefix ' + name);
          break;
        }
      }
    } else files[name] = JSON.parse(b);
  }
  return { files, integrity, digests, gaps };
}
const compare = (a, b) => a != null && b != null && !same(a, b);
export function decode(row) {
  const catalog = inventory().runs.find((r) => r.expId === row.expId);
  if (!catalog || row.cohort !== '414' || row.traffic !== 'historical') {
    // A versioned #412 seal proves file identity only. Never mix these samples with #414.
    const group = ['412', '417', '414'].includes(row.cohort) ? row.cohort : 'other';
    const variant = ['B', 'T', 'S', 'R', 'G', 'A', 'L', 'L2', 'L-Codex', 'source-L', 'source-A'].includes(
      row.program,
    )
      ? row.program
      : 'unknown';
    const disposition = {
      variant,
      cohort: group,
      traffic: ['historical', 'controlled', 'stress', 'prefix', 'replay', 'rescore'].includes(row.traffic)
        ? row.traffic
        : 'unknown',
      availability: 'excluded',
      relevance: group === '412' ? 'uncertain' : 'out-of-scope',
    };
    if (group === '412') {
      const { files, digests } = unpack(row.entries);
      const seal = files['seal.json'];
      disposition.sealMatched =
        !!seal &&
        seal.experiment === row.expId &&
        ['sample.json', 'run.json', 'trace.jsonl'].every(
          (k) => !!digests[k] && digests[k] === seal.hashes?.[k],
        );
    }
    return disposition;
  }
  const bad = (reason, integrity = {}) => ({
    program: catalog.program,
    availability: 'mismatch',
    reason,
    integrity,
  });
  try {
    const { files, integrity, digests, gaps } = unpack(row.entries);
    if (Object.values(integrity).includes('mismatch')) return bad('changed bytes', integrity);
    if (row.checkerRevision && row.checkerRevision !== catalog.commit)
      return bad('historical checker revision mismatch', integrity);
    for (const key of ['program', 'commit', 'archiveSha256', 'planSha256'])
      if (row[key] !== catalog[key]) return bad('identity mismatch', integrity);
    const admission = files['admission.json'],
      receipt = files['receipt.json'],
      delivery = files['delivery.json'];
    if (admission) {
      const { plan, url, ...registration } = admission;
      if (
        plan !== catalog.planSha256 ||
        sha(JSON.stringify(registration) + '\n') !== plan ||
        admission.experiment !== row.expId ||
        admission.id !== row.program ||
        admission.source !== row.commit ||
        admission.archive !== row.archiveSha256 ||
        admission.profileHash !== catalog.profileHash ||
        admission.inputsHash !== catalog.inputsHash ||
        admission.profile?.backend !== catalog.client
      )
        return bad('unregistered admission', integrity);
      integrity['admission.json'] = 'externally_pinned';
    }
    if (receipt && delivery && receipt.delivery !== digests['delivery.json'])
      return bad('receipt mismatch', integrity);
    if (!admission || !delivery || !receipt) gaps.push('missing admission, delivery or receipt');
    const run =
      delivery?.run ??
      (row.program === 'L' ? delivery : null) ??
      files['run.json'] ??
      files['run/live-result.json'] ??
      files['deployment-result.json']?.run;
    const native = files['native.jsonl'],
      events = run?.events ?? run?.native;
    if (
      delivery &&
      delivery.workspace?.candidateDigest &&
      delivery.workspace.candidateDigest !== catalog.archiveSha256
    )
      return bad('worker identity mismatch', integrity);
    if (run?.traffic && run.traffic !== 'model') return bad('traffic mismatch', integrity);
    if (files['check.json'] && delivery && files['check.json'].delivery !== digests['delivery.json'])
      return bad('check digest mismatch', integrity);
    const mirrors = [
      [files['team/team-state.json']?.tasks, delivery?.state?.tasks],
      [files['team/team-state.json']?.delivered, delivery?.state?.delivered],
      [files['run.json'], run],
      [files['deployment-result.json'], delivery],
      [files['run/live-result.json'], run],
      [files['provider.jsonl'], delivery?.requests],
      [files['operations.jsonl'], run?.calls],
      [row.program === 'L' ? native?.map(({ at, ...frame }) => frame) : native, events],
    ];
    for (const [a, b] of mirrors) {
      if (!compare(a, b)) continue;
      if (
        gaps.some((g) => g.startsWith('incomplete prefix')) &&
        Array.isArray(a) &&
        Array.isArray(b) &&
        same(a, b.slice(0, a.length))
      )
        continue;
      return bad('ambiguous mirrors', integrity);
    }
    const requests = delivery?.requests ?? files['provider.jsonl'] ?? files['provider-receipts.jsonl'];
    if (requests?.some((r) => r.model !== catalog.model || r.effort !== catalog.effort))
      return bad('route mismatch', integrity);
    if (!requests || !events || !run?.record) gaps.push('missing trace layer');
    if (!row.checkerRevision) gaps.push('checker revision unknown');
    const record = run?.record ? JSON.parse(run.record) : null;
    if (record?.source?.omitted || record?.report?.evidence === 'partial') gaps.push('incomplete Record');
    if (row.assessment) {
      assert(row.program === 'L' && row.assessment.expId === 'EXP-20261228-17');
      const more = unpack(row.assessment.entries);
      assert(!Object.values(more.integrity).includes('mismatch'));
      assert(Object.keys(more.files).every((n) => n.startsWith('assessment/')));
      Object.assign(files, more.files);
      Object.assign(integrity, more.integrity);
      Object.assign(digests, more.digests);
    }
    if (files['roster.json']) {
      if (digests['roster.json'] !== rosterPins[row.program]) return bad('roster mismatch', integrity);
      integrity['roster.json'] = 'externally_pinned';
    }
    const anchored = admission && delivery && receipt;
    return {
      program: row.program,
      availability: anchored && !gaps.length ? 'verified-artifacts' : 'partial',
      integrity,
      mirrors: mirrors.filter(([a, b]) => a && b).length,
      gaps,
      files,
      digests,
      run,
      record,
      requests,
      native: row.program === 'L' ? (native ?? events) : (events ?? native),
      anchored: Boolean(anchored),
    };
  } catch {
    return bad('invalid source format');
  }
}
