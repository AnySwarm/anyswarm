import { timelines } from './timelines.mjs';
import { admissionBound } from './observations.mjs';
// Only fixed labels, per-run aliases, relative intervals and projected counts
// are eligible for publication. No value read from model text is a chart label.
const names = {
  B: 'Passive Board',
  T: 'Teams',
  S: 'ScaleMAS',
  R: 'Research',
  G: 'Git Compiler',
  A: 'Agensh',
  L: 'Legion',
};
const boundary = {
  T: 'The last admitted task version and a private delivery can coincide. No enqueue timestamp precedes native processing. A DM witness is not a causal model ablation.',
  S: 'Search, visit and inspection are logical reads with accounting writes. A citation shows structural reuse only.',
  R: 'Concurrent sessions and concurrent provider exchanges do not establish simultaneous client submissions.',
  G: 'Git is external. Zero SDK call frames does not imply zero commands. No duration is assigned to contention from a protected-path refusal.',
  A: 'Retirement is a prerequisite to replacement. A late request gives no eligible handover-latency sample.',
  L: 'Pi uses a separate relative clock for native events. Refused posts do not supply eligible mention-wake latency.',
  B: 'A private fragment must be published, read by another participant and used in a same-turn combination. A failed turn remains failed.',
};
const csv = (rows) =>
  rows.map((r) => r.map((v) => (v == null ? '' : JSON.stringify(v))).join(',')).join('\n') + '\n';
const text = (v) => v ?? 'unknown';
const table = (...r) => '| ' + r.map(text).join(' | ') + ' |\n';
const json = (x) => JSON.stringify(x, null, 2) + '\n';
const lines = (x) => x.map((v) => JSON.stringify(v) + '\n').join('');
const clean = (x) => JSON.parse(JSON.stringify(x));
export function coverage(row) {
  const m = row.metrics,
    w = row.witness;
  const list = [];
  const add = (metric, denominator, observed, valid, reason = '', censored = null) => {
    list.push([
      row.program,
      row.expId,
      row.client,
      metric,
      !!m,
      denominator,
      observed,
      valid,
      denominator == null ? null : Math.max(0, denominator - (valid ?? 0)),
      censored,
      reason || (!m ? 'no admitted bytes' : null),
    ]);
  };
  add('provider attempts', row.attempts, m?.attempts, m?.attempts);
  add('usage', row.attempts, m?.usage.known, m?.usage.known, 'cached is a subset');
  add(
    'turns with both bounds',
    m?.turns,
    m?.turns,
    m?.turns != null ? m.turns - (m.active?.incomplete ?? m.turns) : null,
  );
  add('native to SDK', m?.calls, m?.calls, m?.bridged, 'scoped activation and native ID');
  add('response to SDK', m?.calls, m?.calls, m?.modelLinked, 'temporal placement alone insufficient');
  add('tools with operation ID', m?.calls, m?.calls, m?.operations);
  add('pre-serialization arrival', m?.calls, null, null, 'not recorded');
  add('per-turn strict no IO', m?.turns, null, null, 'incomplete IPC coverage');
  add('service-only inference', row.attempts, null, null, 'provider envelope only');
  add('business evidence', 1, w ? 1 : null, w?.status === 'PASS' ? 1 : null, w?.status);
  add('critical chain savings', 1, null, null, 'no frozen observed DAG');
  return list;
}
function profile(row) {
  const { program: p, metrics: m, witness: w, detail } = row;
  let out =
    '# ' +
    p +
    ' · ' +
    names[p] +
    '\n\n' +
    row.expId +
    ' · ' +
    row.client +
    ' ' +
    row.version +
    ' · ' +
    row.availability +
    ' · n=1\n\n';
  out += row.disclosure + ' ' + boundary[p] + '\n\n';
  if (!m)
    return (
      out + 'No admitted trace. No measured latency, utilization or tool count. ' + row.gaps.join(', ') + '\n'
    );
  out += '## Results\n\n';
  out +=
    'Host ' +
    m.outcome +
    ', ' +
    m.execution +
    ', ' +
    m.resources +
    '. Driver span ' +
    m.spanMs +
    ' ms. Occupancy window ' +
    m.windowMs +
    ' ms. ' +
    m.members +
    ' member identities and ' +
    m.sessions +
    ' distinct sessions. ' +
    m.turns +
    ' dispatch records, ' +
    m.zeroTools +
    ' with zero observed SDK tools. Activation overlap includes I/O. Clock for tools is ' +
    m.clock +
    '.\n\n';
  out +=
    m.attempts +
    ' provider attempts, ' +
    m.exchanges +
    ' exchanges, ' +
    m.calls +
    ' SDK calls. ' +
    m.bridged +
    ' native ID joins and ' +
    m.modelLinked +
    ' exact model-to-tool ID joins. The total ratio is ' +
    (m.toolPerAttempt?.toFixed(3) ?? 'unknown') +
    ' calls per attempt across the run. Individual response causation is unknown.\n\n';
  out +=
    '| Member | Turns | Provider | SDK | Known usage | Input | Cached | Output |\n|---|---:|---:|---:|---:|---:|---:|---:|\n';
  for (const a of m.perAgent)
    out += table(
      a.agent,
      a.turns,
      a.requests,
      a.tools,
      a.usage.known,
      a.usage.input,
      a.usage.cached,
      a.usage.output,
    );
  out +=
    '\n| Operation | Frames | Returned | Rejected | Unknown | Median frame ms | Median gap ms | Peak / full second |\n|---|---:|---:|---:|---:|---:|---:|---:|\n';
  for (const a of m.byOp)
    out += table(
      a.op,
      a.count,
      a.results.returned ?? 0,
      a.results.rejected ?? 0,
      a.results.unknown ?? 0,
      a.latencyMs.median,
      a.gapsMs.median,
      a.windows?.[0].peak,
    );
  out +=
    '\n## Analysis\n\n' +
    boundary[p] +
    ' Observed ms can round to zero. No service or pure model timing is inferred. Role-specific aliases below are local to each witness, independent of the member table.\n\n';
  out +=
    '```json\n' +
    json({
      observedActivity: {
        status: m.status,
        toolWindows: m.toolWindows,
        observedObjects: m.objects,
        dispatchWaitMs: m.dispatchWaitMs,
        listHist: m.listHist,
        responseBrackets: m.responseBrackets,
      },
      domain: w,
      observations: detail,
      score: row.assessment,
      missing: row.gaps,
    }) +
    '```\n';
  out +=
    '\n## Next steps\n\nCollect pre-queue timestamps with operation and version identity before attributing waiting. D2 NOT_RUN.\n';
  return out;
}

function svg(rows) {
  const labels = [],
    height = 92 + rows.length * 112;
  const html = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1060 ' +
      height +
      '" width="1060" height="' +
      height +
      '"><rect width="100%" height="100%" fill="#fafafa"/><g font-family="sans-serif" font-size="14" fill="#172e46">',
  ];
  const label = (x, y, t, size = 14) =>
    labels.push('<text x="' + x + '" y="' + y + '" font-size="' + size + '">' + t + '</text>');
  label(22, 30, 'Historical concurrency  ·  #414  ·  one independent window per row', 21);
  label(
    22,
    56,
    'Active turns (blue) and provider attempts (orange). Height = distinct members, 0–4. Horizontal axis = elapsed share of that run.',
  );
  for (const [i, { program, metrics: m }] of rows.entries()) {
    const y = 83 + i * 112;
    label(22, y + 13, names[program], 16);
    label(22, y + 34, (m.windowMs / 1000).toFixed(3) + ' s');
    for (const [n, k] of ['active', 'upstream'].entries()) {
      const base = y + n * 43 + 34;
      html.push('<path stroke="#d6dfe4" d="M166 ' + base + 'h866"/>');
      if (!m[k] || m[k].incomplete) {
        label(172, base - 5, 'Coverage gap');
        continue;
      }
      const x = (t) => (166 + (t * 866) / m.windowMs).toFixed(3);
      const shape = m[k].timeline
        .map(
          ([a, b, people]) =>
            'M' + x(a) + ' ' + base + 'V' + (base - people * 8) + 'H' + x(b) + 'V' + base + 'Z',
        )
        .join('');
      html.push('<path fill="' + (n ? '#ba571d' : '#1d6796') + '" d="' + shape + '"/>');
    }
  }
  return html.concat(labels, '</g></svg>').join('\n');
}

export function publish(result, write) {
  const rows = result.runs.map(({ details, ...r }) => r);
  const active = rows.filter((r) => r.metrics);
  const index = rows.map(({ metrics, witness, assessment, detail, ...base }) => ({
    ...base,
    observed: metrics
      ? {
          spanMs: metrics.spanMs,
          members: metrics.members,
          sessions: metrics.sessions,
          generations: metrics.agentGenerations,
          outcome: metrics.outcome,
          execution: metrics.execution,
          resources: metrics.resources,
          unresolved: metrics.unresolved,
          clock: metrics.clock,
          resolutionMs: metrics.clockResolutionMs,
          omitted: metrics.omitted,
          attempts: metrics.attempts,
          usageKnown: metrics.usage.known,
          turns: metrics.turns,
          sdkCalls: metrics.calls,
          nativeJoins: metrics.bridged,
          operationIds: metrics.operations,
          modelJoins: metrics.modelLinked,
          domain: witness.status,
          assessment: assessment?.status ?? null,
          preQueueArrival: null,
          lossIntervals: null,
        }
      : null,
  }));
  write('inventory.json', json({ ...result, runs: index }));
  write(
    'coverage.csv',
    csv([
      [
        'program',
        'exp',
        'client',
        'metric',
        'artifact_available',
        'denominator',
        'observed',
        'valid_ids',
        'unknown',
        'censored',
        'excluded_reason',
      ],
      ...rows.flatMap(coverage),
    ]),
  );
  const perRun = [
    [
      'program',
      'exp',
      'client',
      'availability',
      'seats',
      'plannedMinutes',
      'driverMs',
      'windowMs',
      'outcome',
      'execution',
      'resources',
      'unresolved',
      'members',
      'sessions',
      'turns',
      'seatSeconds',
      'meanActive',
      'peakActive',
      'providerOverlapMs',
      'attempts',
      'complete',
      'usageKnown',
      'input',
      'cached',
      'output',
      'sdk',
      'reads',
      'writes',
      'witness',
      'observedHandoffs',
      'evidenceGaps',
      'usageMissing',
      'budgetTruncation',
      'criticalSavingsMs',
    ],
  ];
  for (const row of rows) {
    const m = row.metrics;
    perRun.push([
      row.program,
      row.expId,
      row.client,
      row.availability,
      row.seats,
      row.minutes,
      m?.spanMs,
      m?.windowMs,
      m?.outcome,
      m?.execution,
      m?.resources,
      m?.unresolved,
      m?.members,
      m?.sessions,
      m?.turns,
      m?.active?.incomplete ? null : m?.active?.seatSeconds,
      m?.active?.incomplete ? null : m?.active?.meanMembers,
      m?.active?.incomplete ? null : m?.active?.peakMembers,
      m?.upstream?.incomplete ? null : m?.upstream?.overlapMs,
      row.attempts,
      row.complete,
      m?.usage.known,
      m?.usage.input,
      m?.usage.cached,
      m?.usage.output,
      m?.calls,
      m?.calls ? (m.logical.read ?? 0) : null,
      m?.calls ? (m.logical.write ?? 0) : null,
      row.witness?.status,
      row.witness?.handoffs?.length,
      row.gaps.length,
      m?.usage.missing,
      'unknown',
      null,
    ]);
  }
  write('per-run.csv', csv(perRun));
  const detail = result.runs.flatMap(
    (row) => row.details?.turns.map((t) => ({ program: row.program, ...t })) ?? [],
  );
  write(
    'per-turn.csv',
    csv([
      [
        'program',
        'agent',
        'generation',
        'activation',
        'dispatchedMs',
        'endMs',
        'outcome',
        'attempts',
        'sdkCalls',
        'knownUsage',
        'input',
        'cached',
        'output',
        'durationMs',
        'queuedToDispatchMs',
        'list',
        'maxList',
        'strictNoIO',
      ],
      ...detail.map((t) => [
        t.program,
        t.agent,
        t.generation,
        t.activation,
        t.start,
        t.end,
        t.outcome,
        t.requests,
        t.tools,
        t.usage.known,
        t.usage.input,
        t.usage.cached,
        t.usage.output,
        t.duration,
        t.dispatchWaitMs,
        t.list,
        t.maxList,
        t.strictNoIO,
      ]),
    ]),
  );
  const profiles = rows.map(profile);
  rows.forEach((r, i) => write(r.program + '.md', profiles[i]));
  write('profiles.md', profiles.join('\n---\n\n'));
  if (active.length) write('concurrency.svg', svg(active));
  const timeline = timelines(active);
  if (timeline) write('chains.svg', timeline);
  const report = clean({ ...result, runs: rows });
  write('summary.json', json(report));
  write(
    'handoffs.jsonl',
    lines(
      rows.flatMap((r) =>
        (r.witness?.handoffs ?? []).map((h) => ({
          program: r.program,
          exp: r.expId,
          clock: r.program === 'G' ? 'service and clone clock, host alignment unproven' : r.metrics.clock,
          boundary: boundary[r.program],
          witness: r.witness.status,
          ...h,
          critical: 'INCONCLUSIVE',
        })),
      ),
    ),
  );
  write(
    'replay.json',
    json({
      status: 'INCONCLUSIVE',
      naturalReplays: 0,
      admissionBound: admissionBound(rows.find((row) => row.program === 'A')),
      scope: 'fixed-dependency latency intervention',
      opportunities: rows.map((r) => ({
        program: r.program,
        status: 'INCONCLUSIVE',
        reason: r.metrics ? boundary[r.program] : 'no selected raw evidence',
      })),
      selection:
        'Only measured delivery chains with known entry, dependency, workload and endpoint can be replayed. No matched counterfactual is available.',
    }),
  );
  const get = (id) => rows.find((r) => r.program === id);
  const r = get('R').detail,
    a = get('A').detail,
    t = get('T').metrics,
    s = get('S').metrics;
  const pair = r?.firstDistinctPair;
  const decision = [
    '# Results',
    'Seven historical #414 candidates, ' +
      active.length +
      ' admitted original datasets. Two source arms excluded. No fresh inference.',
    'Verified critical-path savings are unknown. No unobserved time is assigned to the Host.',
    '**COVERAGE_GAP** · No optimization recommended.',
    '## Analysis',
    t
      ? 'Teams recorded ' +
        t.calls +
        ' SDK calls in ' +
        t.turns +
        ' turns. Longest observed same-turn list streak ' +
        text(t.maxList) +
        '.'
      : 'Teams tool distribution unknown.',
    s
      ? 'ScaleMAS recorded ' +
        s.calls +
        ' SDK calls including ' +
        s.committedReads +
        ' committed logical reads. Accounting is distinct from contention.'
      : 'ScaleMAS accounting unknown.',
    pair
      ? 'First distinct Research readers have ' +
        text(pair.providerOverlapMs) +
        ' ms of overlap between preceding provider spans. The observed handlers start ' +
        text(pair.handlerStartDeltaMs) +
        ' ms apart. Demand before client serialization is unknown.'
      : 'Research demand unknown.',
    a
      ? 'Agensh retirement requests eligible by time alone ' +
        a.eligibleAtRequest +
        '/' +
        a.retireMs.length +
        '. No estimate of handover cost.'
      : 'Handover opportunity unknown.',
    '## Next steps',
    'First test paired fixed submissions before and after the native queue. If neither submission arrives before the first response, that pair supplies no simultaneous demand. If both arrive and the second waits, check the service envelope and artifact dependency before assigning any task impact.',
    'Capture pre-serialization arrival and dispatch on a shared monotonic clock, preserving native ID, Turn, receipt and artifact version. Validate instrumentation with fixed replies first. D2 NOT_RUN. No optimization, ranking or new model budget.',
  ];
  write('decision.md', decision.join('\n\n') + '\n');
}
