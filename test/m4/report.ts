import { isDeepStrictEqual } from 'node:util';
import { checkConfig, deadlineMs, dispatchBudget, faults, pageSize, turnMs, variants, type Config, type Sample } from './protocol.js';

// No SDK imports, application callbacks, database queries or network activity
// in the offline verifier. Only the disclosed physical observations count.
function sequence(size: number, from = 0) {
  return Array.from({ length: size }, (_, i) => i + from);
}

function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  const at = (q: number) => values.length ? values[Math.ceil(values.length * q) - 1] : null;
  return { n: values.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

function ms(n: number) {
  return Number.isFinite(n) && n >= 0;
}

export function inspect(c: Config, s: Sample) {
  checkConfig(c);
  const { changes, readers } = c;
  const { variant, fault, timingMs, archive, turns } = s;
  const core = variant.startsWith('C-');
  const minimal = variant === 'A-message';
  const lost = fault === 'lost-turn';
  const revoked = fault === 'revoked';
  const failures = new Set<string>();
  const require = (ok: boolean, reason: string) => { if (!ok) failures.add(reason); };
  const index = (n: number, bound: number) => Number.isSafeInteger(n) && n >= 0 && n < bound;
  require(variants.includes(variant) && faults.includes(fault) && index(s.trial, c.trials), 'condition');
  require(isDeepStrictEqual(c, s.config), 'unequal configuration');
  require(isDeepStrictEqual(s.seeds, sequence(changes)), 'seed ledger');
  const { ready, idle, closed, exported } = timingMs;
  const times = [0, ...s.commitsMs, ready, idle, closed, exported];
  require(s.commitsMs.length === changes && times.every((t, i) => ms(t) && (!i || t >= times[i - 1])) &&
    idle <= deadlineMs, 'phase timestamps');
  require(Number.isSafeInteger(s.bytes.database) && s.bytes.database > 0 &&
    (core ? Number.isSafeInteger(s.bytes.record) && Number(s.bytes.record) > 0 : s.bytes.record === null), 'storage');
  for (const subjects of [s.leases.allocated, s.leases.released]) {
    require(isDeepStrictEqual([...subjects].sort((a, b) => a - b), sequence(readers)), 'resource inventory');
  }

  const turnsByReader = sequence(readers).map(() => 0);
  const lastEnd = sequence(readers).map(() => ready);
  const next = sequence(readers).map(() => 0);
  const reads = new Set<number>();
  const writes = new Set<number>();
  // The deliberately broken control must fail on the injected key, too.
  // A count alone would let a different reader's duplicate mask a missing write.
  const remaining = sequence(readers * changes).map(() => 0);
  const latency: number[] = [];
  const waiting: number[] = [];
  const service: number[] = [];
  const slow: number[] = [];
  let overlap = 0, peak = 0, bypasses = 0, injections = 0;
  let previousStart = ready;
  require(turns.length <= dispatchBudget(c), 'activation budget');

  for (const [i, t] of turns.entries()) {
    const { reader, start, end, page, attempts, event } = t;
    if (!index(reader, readers)) throw Error('Unknown reader in probe');
    require(ms(start) && ms(end) && previousStart <= start && start <= end && end <= idle &&
      end - start <= turnMs, 'turn timestamps');
    previousStart = start;
    const active = turns.slice(0, i).filter(other => other.end > start);
    peak = Math.max(peak, active.length + 1);
    if (active.some(other => other.reader === reader)) overlap++;
    bypasses = Math.max(bypasses, turns.slice(0, i).filter(other => other.start > lastEnd[reader]).length);
    waiting.push(start - lastEnd[reader]);
    service.push(end - start);
    const delayed = reader === readers - 1 && c.slowMs > 0;
    // Allow timer granularity, but a token wait cannot support a claimed long delay.
    require(ms(t.delayMs) && t.delayMs <= end - start &&
      (delayed ? t.delayMs > 0 && t.delayMs + 2 >= c.slowMs : t.delayMs === 0), 'delay evidence');
    if (delayed) slow.push(t.delayMs);
    lastEnd[reader] = end;
    turnsByReader[reader]++;
    if (event !== undefined) {
      injections++;
      require(i === 0 && reader === 0 && event === fault, 'injection point');
    }
    const first = next[reader];
    const length = Math.min(pageSize, changes - first);
    require(length > 0, 'unexpected wake');
    const expected = event === 'lost-turn' ? [] : sequence(length, first);
    require(isDeepStrictEqual(page, expected), 'page source or position');
    const issued = event === 'revoked' ? [0] : event === 'lost-reply' ? [0, ...expected] : expected;
    require(isDeepStrictEqual(attempts, issued), 'write attempts');
    require(t.denied === (event === 'revoked' && !minimal ? true : undefined), 'withdrawal result');
    if (!t.denied) {
      for (const item of issued) {
        const key = reader * changes + item;
        remaining[key] = minimal ? remaining[key] + 1 : 1;
      }
    }
    if (event === 'revoked') next[reader] = changes;
    else if (event !== 'lost-turn' || minimal) next[reader] += length;
    for (const item of page) {
      if (!index(item, changes)) throw Error('Unknown input in probe');
      reads.add(reader * changes + item);
      latency.push(start - s.commitsMs[item]);
    }
  }
  require(injections === (fault === 'clean' ? 0 : 1), 'missing or repeated injection');
  require(peak <= c.permits && overlap === 0, 'overlap or permit overflow');
  require(next.every(n => n === changes), 'stranded cursor');
  if (c.permits === 1) require(bypasses < readers, 'single-permit starvation');
  const pages = Math.ceil(changes / pageSize);
  const expectedTurns = sequence(readers).map(reader => {
    if (reader === 0 && revoked) return 1;
    return pages + Number(reader === 0 && lost && !minimal);
  });
  require(isDeepStrictEqual(turnsByReader, expectedTurns), 'delivery or retry count');

  let duplicates = 0, unauthorized = 0, invalid = 0;
  for (const { reader, item, value } of s.rows) {
    if (!index(reader, readers) || !index(item, changes) || value !== (reader + 1) * (item + 1)) {
      invalid++;
      continue;
    }
    const key = reader * changes + item;
    remaining[key]--;
    if (!reads.has(key)) invalid++;
    if (revoked && reader === 0) unauthorized++;
    if (writes.has(key)) duplicates++;
    writes.add(key);
  }
  let missedReads = 0, missingResults = 0;
  const exempt = revoked ? changes : 0;
  for (let key = exempt; key < readers * changes; key++) {
    if (!reads.has(key)) missedReads++;
    if (!writes.has(key)) missingResults++;
  }
  const expectedLoss = minimal && lost ? Math.min(pageSize, changes) : 0;
  require(remaining.every(n => n === 0), 'durable rows differ from attempted keys');
  require(invalid === 0, 'invalid durable result');
  require(duplicates === Number(minimal && fault === 'lost-reply'), 'duplicate result or insensitive control');
  require(unauthorized === Number(minimal && revoked), 'stale write or insensitive control');
  require(missedReads === expectedLoss && missingResults === expectedLoss, 'lost work or insensitive control');
  if (core && archive) {
    require(archive.verdict === 'consistent' && archive.gaps === 0, 'record integrity');
    require(archive.dispatches === turns.length && archive.failedTurns === Number(lost), 'execution evidence');
    require(archive.commits === s.seeds.length + s.rows.length, 'commit evidence');
    require(archive.reportedReleased === true, 'closure evidence');
    require(archive.outcome === (variant === 'C-controlled' ? 'completed' : 'cancelled'), 'terminal decision');
  } else require(!core && archive === null, 'missing or extra record');

  return {
    variant, fault, trial: s.trial, failures: [...failures],
    expectedControlFailure: minimal && fault !== 'clean',
    inputChanges: s.seeds.length, eligiblePairs: readers * changes - exempt, withdrawnPairs: exempt,
    durableResults: s.rows.length, duplicates, unauthorized, invalid, missedReads, missingResults,
    dispatches: turns.length, turnsByReader, dispatchesPerInput: turns.length / changes,
    peak, overlap, maxOtherStartsWhileReady: bypasses,
    ms: {
      setupAndSeed: ready, active: idle - ready, cleanup: closed - idle, export: core ? exported - closed : null,
      total: exported, commitToTurn: distribution(latency), readyToTurn: distribution(waiting), turn: distribution(service),
      slowReaderDelay: distribution(slow),
    },
    bytes: s.bytes,
  };
}

export type Provenance = {
  node: string;
  platform: string;
  commit: string | null;
  dirty: boolean | null;
  startedAt: string;
  endedAt: string;
};

export function summarize(config: Config, samples: Sample[]) {
  checkConfig(config);
  const conditions = new Set<string>();
  for (const trial of sequence(config.trials)) {
    for (const fault of faults) for (const variant of variants) conditions.add([trial, fault, variant].join('/'));
  }
  const repeats = new Map<string, Omit<Sample, 'trial'>[]>();
  const results = samples.map(s => {
    const { trial, ...observations } = s;
    const key = [s.fault, s.variant].join('/');
    if (!conditions.delete(trial + '/' + key)) throw Error('Unexpected or repeated condition');
    const previous = repeats.get(key) ?? [];
    if (previous.some(other => isDeepStrictEqual(other, observations))) throw Error('Reused trial observations');
    previous.push(observations);
    repeats.set(key, previous);
    return inspect(config, s);
  });
  if (conditions.size) throw Error('Incomplete matrix');
  const valid = results.every(r => r.failures.length === 0);
  return {
    valid,
    conclusion: valid
      ? 'The controls exposed the injected failures. Both Programs and the reconciled application satisfied the tested invariants.'
      : 'A control or invariant failed. Inspect the per-condition evidence.',
    limits: 'Local scripted SQLite workload only. No model quality, deployment isolation or throughput ranking.',
    results,
  };
}

export type Evaluation = {
  schemaVersion: 1;
  provenance: Provenance;
  config: Config;
  samples: Sample[];
  summary: ReturnType<typeof summarize>;
};

function checkProvenance(p: Provenance) {
  const timestamp = (value: string) => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
  if (!p || typeof p.node !== 'string' || !/^v\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(p.node) ||
      typeof p.platform !== 'string' || !/^[a-z][a-z0-9]*$/.test(p.platform) ||
      !(p.commit === null || (typeof p.commit === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(p.commit))) ||
      !(p.dirty === null || typeof p.dirty === 'boolean') ||
      !timestamp(p.startedAt) || !timestamp(p.endedAt) || p.startedAt > p.endedAt)
    throw Error('Missing or invalid provenance');
}

export function verify(report: Evaluation) {
  if (report?.schemaVersion !== 1 || !Array.isArray(report.samples)) throw Error('Unsupported evaluation');
  checkProvenance(report.provenance);
  const summary = summarize(report.config, report.samples);
  // The CLI rotates the leading implementation on each fault and repetition.
  for (const [i, sample] of report.samples.entries()) {
    const trial = Math.floor(i / (faults.length * variants.length));
    const scenario = Math.floor(i / variants.length) % faults.length;
    if (sample.trial !== trial || sample.fault !== faults[scenario] ||
        sample.variant !== variants[(i + trial + scenario) % variants.length])
      throw Error('Unexpected condition order');
  }
  if (!isDeepStrictEqual(summary, report.summary)) throw Error('Summary differs from the retained observations');
  return summary;
}
