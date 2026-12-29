// Node 24, offline only. Intermediate directories contain private evidence.
// No dynamic imports from the manifest, subprocesses, profile loading or network.
import { mkdirSync, readFileSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { decode, inventory, plan, sha, snapshot } from './evidence.mjs';
import { summarize } from './metrics.mjs';
import { replay } from './causal.mjs';
import { assess } from './scoring.mjs';
import { teams, scale } from './ts-witness.mjs';
import { board, research } from './br-witness.mjs';
import { git, agensh, legion } from './gal-witness.mjs';
import { teamGraph, admissionControl, researchDemand } from './observations.mjs';
import { coverage, publish } from './publish.mjs';

const verifyArtifact = { B: board, T: teams, S: scale, R: research, G: git, A: agensh, L: legion };
const definitions = inventory();
const str = (x) => JSON.stringify(x) + '\n';
const lines = (rows) => rows.map(str).join('');
const get = (path) => {
  const file = resolve(path);
  assert(lstatSync(file).isFile() && realpathSync(file) === file);
  return readFileSync(file);
};
const json = (path) => JSON.parse(get(path));
function evaluate(snapshots) {
  const items = snapshots.map(decode);
  const excluded = [...definitions.excluded, ...items.filter((x) => x.availability === 'excluded')];
  const runs = definitions.runs.map((entry) => {
    const row = items.find((x) => x.program === entry.program);
    const base = {
      ...entry,
      metrics: null,
      witness: null,
      assessment: null,
      detail: null,
      integrity: row?.integrity ?? {},
      gaps: ['no selected evidence'],
    };
    if (!row) return base;
    const availability = row.availability;
    if (availability === 'mismatch') return { ...base, availability, gaps: [row.reason] };
    if (!row.anchored) return { ...base, availability: 'partial', gaps: row.gaps };
    try {
      const details = summarize(row);
      if (!details) return { ...base, availability: 'partial', gaps: row.gaps };
      const { metrics } = details;
      const id = row.program;
      const gaps = [...row.gaps, ...metrics.gaps];
      if (metrics.attempts > entry.attempts || (metrics.status.completed ?? 0) > entry.complete)
        throw Error('registration conflict');
      if (metrics.attempts !== entry.attempts || (metrics.status.completed ?? 0) !== entry.complete)
        gaps.push('incomplete request ledger');
      const witness = verifyArtifact[id](row.files);
      const assessment = 'AL'.includes(id) ? assess(row) : null;
      if (assessment?.status === 'MISMATCH') throw Error('score disagreement');
      const detail =
        id === 'R'
          ? researchDemand(details)
          : id === 'T'
            ? teamGraph(row.files)
            : id === 'A'
              ? admissionControl(row.files)
              : null;
      if (witness.status !== 'PASS') gaps.push('incomplete domain witness');
      const complete = availability === 'verified-artifacts' && !gaps.length;
      return {
        ...base,
        availability: complete ? 'verified-artifacts' : 'partial',
        mirrors: row.mirrors,
        gaps,
        metrics,
        witness,
        assessment,
        detail,
        details,
      };
    } catch {
      return { ...base, availability: 'mismatch', gaps: ['ambiguous identity, chronology or assessment'] };
    }
  });
  const imported = runs.filter((x) => x.metrics).length;
  return {
    schema: 1,
    runs,
    excluded,
    imported,
    historyCoverage: { admitted: imported, candidates: runs.length },
    freshModelCoverage: { observed: 0, programs: runs.length, status: 'NOT_RUN' },
    verifiedOpportunityCoverage: {
      programsWithMatchedCausalReplay: 0,
      programsReviewed: imported,
      eligibleOpportunities: null,
    },
    decision: 'COVERAGE_GAP',
    recommendations: [],
    D2: 'NOT_RUN',
    modelRequests: 0,
  };
}

function main() {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  const options = Object.fromEntries(
    ['out', 'catalog', 'inventory', 'manifest', 'dataset', 'tier', 'selection', 'traffic'].map((k) => [
      k,
      { type: 'string' },
    ]),
  );
  const { values: a } = parseArgs({ args, options, strict: true });
  assert(a.out);
  mkdirSync(a.out, { mode: 0o700 });
  const write = (file, data) => writeFileSync(join(a.out, file), data, { flag: 'wx', mode: 0o600 });
  const save = (file, data) => write(file, str(data));
  const status = (verdict, counts = {}) => {
    const record = {
      command: commands.includes(command) ? command : 'unsupported',
      verdict,
      ...counts,
      modelRequests: 0,
    };
    save('status.json', record);
    console.log(str(record).trim());
    if (['BLOCKED', 'INVALID', 'DIVERGED', 'MISMATCH'].includes(verdict)) process.exitCode = 1;
  };
  function seal(stage, raw) {
    write('.gitignore', '*\n');
    write('private.gz', raw);
    save('seal.json', { schema: 1, stage, sha256: sha(raw), bytes: raw.length });
  }
  try {
    if (
      !commands.includes(command) ||
      command === 'collect' ||
      (a.tier && a.tier !== 'offline') ||
      (a.traffic && a.traffic !== 'controlled')
    )
      return status('BLOCKED');
    if (command === 'inventory') {
      const catalog = a.catalog ? json(a.catalog) : plan;
      save('inventory.json', inventory(catalog));
      return status('CATALOG', { programs: 7, imported: 0 });
    }
    if (command === 'replay') {
      if (a.traffic !== 'controlled') return status('BLOCKED');
      const input = get(a.selection),
        result = replay(JSON.parse(input));
      save('replay.json', { ...result, selectionSha256: sha(input), naturalSamples: 0 });
      return status(result.status);
    }
    if (command === 'ingest') {
      assert.deepEqual(json(join(a.inventory, 'inventory.json')), definitions);
      const selected = snapshot(json(a.manifest));
      seal('ingest', gzipSync(str(selected)));
      const rows = selected.map(decode);
      const states = rows.map((x) => ({
        program: x.program ?? null,
        availability: x.availability,
        reason: x.reason ?? null,
      }));
      save('ingestion.json', states);
      return status(
        rows.some((x) => x.availability === 'mismatch')
          ? 'MISMATCH'
          : rows.length
            ? 'SNAPSHOT'
            : 'SUMMARY_ONLY',
        { selected: rows.length },
      );
    }
    const meta = json(join(a.dataset, 'seal.json')),
      raw = get(join(a.dataset, 'private.gz'));
    assert(meta.schema === 1 && meta.stage === (command === 'verify' ? 'ingest' : 'verify'));
    if (meta.sha256 !== sha(raw) || meta.bytes !== raw.length) return status('MISMATCH');
    // Re-read the embedded bytes. No cached pass flags and no dereferencing paths.
    const result = evaluate(JSON.parse(gunzipSync(raw)));
    const count = { imported: result.imported, programs: 7 };
    const mismatch = result.runs.some((x) => x.availability === 'mismatch');
    if (command === 'plan') {
      save('plan.json', {
        ...plan.proposals[0],
        allowLive: false,
        modelRequests: 0,
        D2: 'NOT_RUN',
        blocked: ['no authorization', 'no price bound', 'no live collector'],
        source: meta.sha256,
      });
      return status(mismatch ? 'MISMATCH' : 'OFFLINE', count);
    }
    if (command === 'verify') {
      seal('verify', raw);
      const files = {};
      const emit = (name, rows) => {
        const b = lines(rows);
        write(name, b);
        files[name] = { sha256: sha(b), rows: rows.length };
      };
      for (const file of ['turns', 'events', 'attempts', 'calls', 'edges'])
        emit(
          file + '.jsonl',
          result.runs.flatMap((r) => r.details?.[file]?.map((x) => ({ ...x, run: r.program })) ?? []),
        );
      emit(
        'runs.jsonl',
        result.runs.map(({ details, ...row }) => ({
          schema: 1,
          run: row.program,
          dataset: meta.sha256,
          ...row,
        })),
      );
      emit(
        'objects.jsonl',
        result.runs.flatMap((r) => (r.witness?.handoffs ?? []).map((h) => ({ run: r.program, ...h }))),
      );
      emit(
        'coverage.jsonl',
        result.runs.flatMap((r) =>
          coverage(r).map(
            ([
              run,
              expId,
              client,
              metric,
              available,
              expected,
              observed,
              valid,
              unknown,
              censored,
              reason,
            ]) => ({
              run,
              expId,
              client,
              metric,
              available,
              expected,
              observed,
              valid,
              unknown,
              censored,
              reason,
              resolutionMs: r.metrics?.clockResolutionMs ?? null,
              gaps: r.gaps,
              integrity: r.integrity,
            }),
          ),
        ),
      );
      emit(
        'verdicts.jsonl',
        result.runs.map((r) => ({ run: r.program, witness: r.witness, assessment: r.assessment })),
      );
      save('streams.json', files);
      return status(mismatch ? 'MISMATCH' : result.imported ? 'RECOMPUTED' : 'SUMMARY_ONLY', count);
    }
    assert(command === 'characterize');
    publish(result, write);
    return status(mismatch ? 'MISMATCH' : result.decision, count);
  } catch {
    return status('INVALID');
  }
}
const commands = ['inventory', 'ingest', 'verify', 'plan', 'characterize', 'replay', 'collect'];
try {
  main();
} catch {
  console.error(
    'Invalid arguments or unsafe/existing output. Use a fresh local directory. No model requests.',
  );
  process.exitCode = 1;
}
