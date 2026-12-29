import { isDeepStrictEqual as equal } from 'node:util';
import { sha } from './evidence.mjs';
import { burst } from './causal.mjs';

const knownOps = new Set(
  'team_send team_list team_checkpoint team_brief team_claim team_create team_assign team_complete team_deliver knowledge_search_datastore knowledge_publish_message knowledge_visit_messages resources_inspect_resource board_write board_read board_publish board_history board_unfold board_snapshot board_grep messages_send messages_post messages_directory messages_inbox retire local_workspace_status local_workspace_commit local_workspace_sync local_workspace_publish local_workspace_diff message_board_post message_board_read message_board_wait research_task research_plan research_publish research_rotate research_findings research_assign research_source research_audit research_citation_task research_memory research_finish research_submit'.split(
    ' ',
  ),
);
const reads = new Set(
  'list brief search_datastore visit_messages inspect_resource read history snapshot grep unfold directory inbox status diff task findings source citation_task memory'.split(
    ' ',
  ),
);
const opName = (x) => (knownOps.has(x) ? x : 'other');
const shortName = (x) =>
  x.replace(/^(team|knowledge|resources|research|board|messages|local_workspace|message_board)_/, '');
const key = (...parts) => JSON.stringify(parts);
const number = (x) => (Number.isSafeInteger(x) && x >= 0 ? x : null);
const count = (xs, f) =>
  xs.reduce((out, x) => {
    const k = f(x);
    out[k] = (out[k] ?? 0) + 1;
    return out;
  }, {});
// Count adjacent equal operations only within the same member activation.
function repeatCounts(rows) {
  const longest = new Map();
  for (const [, turn] of side(rows, (x) => x.activation)) {
    let previous = null,
      n = 0;
    for (const { op } of turn) {
      n = op === previous ? n + 1 : 1;
      previous = op;
      longest.set(op, Math.max(n, longest.get(op) ?? 0));
    }
  }
  return Object.fromEntries(longest);
}
const sum = (xs) => xs.reduce((n, x) => n + x, 0);
const unique = (xs) => new Set(xs).size;
const fraction = (a, b) => (b ? a / b : null);
const delta = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null);
const side = (xs, f) => [...new Set(xs.map(f))].map((k) => [k, xs.filter((x) => f(x) === k)]);
export function stats(samples) {
  const a = samples.filter(Number.isFinite).sort((x, y) => x - y),
    n = a.length;
  return {
    n,
    unknown: samples.length - n,
    min: a[0] ?? null,
    median: n ? (a[(n - 1) >> 1] + a[n >> 1]) / 2 : null,
    max: a.at(-1) ?? null,
    p95: n >= 100 ? a[Math.ceil(0.95 * n) - 1] : null,
    p99: n >= 1000 ? a[Math.ceil(0.99 * n) - 1] : null,
  };
}
// Half-open intervals. Keep a separate count of simultaneous identities and
// simultaneous requests (one member can own more than one request).
export function concurrency(rows, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const marks = [];
  let incomplete = 0;
  for (const x of rows) {
    if (delta(x.start, x.end) === null || !x.agent) {
      incomplete++;
      continue;
    }
    const a = Math.max(x.start, 0),
      b = Math.min(duration, x.end);
    if (a < b) marks.push([a, 1, x.agent], [b, -1, x.agent]);
  }
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const active = new Map(),
    timeline = [],
    wallMs = {},
    requestMs = {};
  let last = 0,
    total = 0,
    occupied = 0;
  for (const [t, n, id] of [...marks, [duration, 0, null]]) {
    if (t > last) {
      const ms = t - last;
      timeline.push([last, t, active.size, total]);
      wallMs[active.size] = (wallMs[active.size] ?? 0) + ms;
      requestMs[total] = (requestMs[total] ?? 0) + ms;
      occupied += active.size * ms;
    }
    total += n;
    const next = (active.get(id) ?? 0) + n;
    if (next) active.set(id, next);
    else active.delete(id);
    last = t;
  }
  return {
    incomplete,
    wallMs,
    requestMs,
    peakMembers: Math.max(...Object.keys(wallMs).map(Number)),
    overlapMs: sum(
      Object.entries(wallMs)
        .filter(([n]) => Number(n) >= 2)
        .map(([, v]) => v),
    ),
    seatSeconds: occupied / 1000,
    meanMembers: occupied / duration,
    timeline,
  };
}

function windows(rows, duration) {
  if (!duration || duration > 24 * 3600_000 || rows.some((x) => x.start === null)) return null;
  return [1000, 10000].map((ms) => {
    const buckets = Array(Math.ceil(duration / ms)).fill(0);
    for (const x of rows) if (x.start >= 0 && x.start < duration) buckets[Math.floor(x.start / ms)]++;
    const tailMs = duration % ms,
      tailCount = tailMs ? buckets.pop() : null;
    return {
      ms,
      full: buckets.length,
      empty: buckets.filter((n) => !n).length,
      peak: buckets.length ? Math.max(...buckets) : null,
      tailMs,
      tailCount,
    };
  });
}
function intervals(rows) {
  const starts = rows
    .map((x) => x.start)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return stats(starts.slice(1).map((t, i) => t - starts[i]));
}
function usage(rows) {
  const known = rows.filter((x) => x.input !== null && x.output !== null);
  const total = (k) => (known.some((x) => x[k] !== null) ? sum(known.map((x) => x[k] ?? 0)) : null);
  return {
    known: known.length,
    missing: rows.length - known.length,
    input: total('input'),
    cached: total('cached'),
    cachedUnknown: known.filter((x) => x.cached === null).length,
    output: total('output'),
  };
}
function distinct(xs, id) {
  const by = new Map();
  for (const [i, x] of xs.entries()) {
    const k = id(x, i);
    if (by.has(k) && !equal(by.get(k), x)) throw Error('conflicting identities');
    by.set(k, x);
  }
  return [...by.values()];
}
const allowedStatus = new Set(['completed', 'failed', 'interrupted', 'rejected', 'incomplete']);
function alias(prefix) {
  const ids = new Map();
  return (v) => {
    if (v === undefined || v === null) return null;
    if (!ids.has(v)) ids.set(v, prefix + (ids.size + 1));
    return ids.get(v);
  };
}
function versionObject(event) {
  const t = event.arguments ?? {};
  if (typeof t.task === 'string') return ['task', t.task];
  if (typeof t.task?.id === 'string') return ['task', t.task.id];
  if (typeof t.target === 'string') return ['mailbox', t.target];
  if (typeof t.source === 'string') return ['source', t.source];
  if (typeof t.address === 'string') return ['resource', t.address];
  if (event.name === 'team_list') return ['team', 'graph'];
  if (event.name === 'board_read' || event.name === 'board_write') return ['board', 'state'];
  if (event.name === 'knowledge_search_datastore') return ['index', 'knowledge'];
  return null;
}
function attestation(item) {
  if (!item) return 'unknown';
  if (item.ok === false) return item.code === 'UNKNOWN' ? 'unknown' : 'rejected';
  if (!item.ok) return 'unknown';
  if (
    ['rejected', 'failed', 'denied', 'error'].includes(item.value?.status) ||
    item.value?.isError === true ||
    item.value?.ok === false
  )
    return 'rejected';
  return 'returned';
}
export function summarize(decoded) {
  const { program, run, record, native, requests } = decoded;
  if (!run || !record || !native || !requests) return null;
  if (!Array.isArray(record.facts) || !Array.isArray(requests) || !Array.isArray(native) || !record.runId)
    throw Error('missing source identity');
  const origin = program === 'L' ? run.start : run.startedAt;
  const span = program === 'L' ? number(run.elapsed) : delta(origin, run.endedAt);
  if (!Number.isFinite(origin) || !span) return null;
  const window = program === 'L' ? Math.min(span, 1800000) : Math.min(span, number(run.durationMs) ?? span);
  const actor = alias('m'),
    turnId = alias('t'),
    callId = alias('c'),
    object = alias('o'),
    opId = alias('p'),
    exchange = alias('x'),
    session = alias('s');
  const runId = record.runId;
  const clock =
    program === 'L' ? 'legion-relative-ms' : program === 'A' ? 'agensh-logical-ms' : 'host-wall-ms';
  const agentKey = (a) => key(a.id, a.generation);
  const scope = (x) => key(x.agent.id, x.agent.generation, x.activation.id);
  const frameKey = (x) => key(scope(x), x.id);
  const events = [],
    edges = [],
    turns = [],
    gaps = [],
    calls = [],
    attempts = [];
  const hosts = new Map(),
    sessions = new Map(),
    nativeIds = new Map(),
    reply = new Map();
  const members = new Map();
  const at = (x) => (Number.isFinite(x.at) ? x.at - (program === 'L' ? 0 : origin) : null);
  const add = (source, seq, time, kind, fields = {}, epoch = 1) => {
    const event = {
      schema: 1,
      run: program,
      source,
      seq,
      epoch,
      clock: source === 'session' ? clock : 'host-wall-ms',
      monoNs: null,
      wallMs: source === 'session' && program === 'L' ? null : time === null ? null : origin + time,
      relativeMs: time,
      kind,
      ...fields,
    };
    events.push(event);
    return [program, source, epoch, seq].join('/');
  };
  const link = (from, to, relation, witness) =>
    edges.push({ from, to, relation, witness, certainty: 'observed', version: 1 });
  const seqs = distinct(native, (x, i) => x.seq ?? i);
  const allFrames = seqs.filter((x) => x.agent?.id && x.activation?.id);
  for (const x of allFrames) {
    if (
      x.agent.run !== runId ||
      x.activation.run !== runId ||
      !Number.isInteger(x.agent.generation) ||
      x.agent.generation < 1
    )
      throw Error('foreign session');
    actor(agentKey(x.agent));
    const prev = members.get(key(x.agent.id, x.activation.id));
    if (prev && prev !== x.agent.generation) throw Error('generation conflict');
    members.set(key(x.agent.id, x.activation.id), x.agent.generation);
  }
  const facts = distinct(record.facts, (f) => key(f.epoch, f.seq));
  let previous = 0;
  for (const f of facts) {
    if (f.runId !== runId) throw Error('foreign fact');
    if (f.seq !== previous + 1) gaps.push('host sequence gap');
    previous = f.seq;
    const time = Date.parse(f.at) - origin;
    if (!Number.isFinite(time)) throw Error('invalid date');
    const id = f.subject?.kind === 'activation' ? f.subject.id : null;
    const g = members.get(key(f.actorId, id)) ?? null;
    const who = g ? actor(key(f.actorId, g)) : null;
    if (!Number.isSafeInteger(f.seq) || !Number.isSafeInteger(f.epoch)) throw Error('source position');
    const kind = /^activation\.(queued|dispatched|accepted|settled|failed|unknown|cancelled)$/.test(f.kind)
      ? f.kind
      : [
            'agent.stopped',
            'agent.ready',
            'medium.read',
            'medium.committed',
            'resource.allocated',
            'resource.released',
            'run.open',
            'run.closed',
            'run.closing',
          ].includes(f.kind)
        ? f.kind
        : 'other';
    const ref = add(
      'host',
      f.seq,
      time,
      kind,
      { agent: who, generation: g, activation: turnId(id), operation: opId(f.operationId) },
      f.epoch,
    );
    if (!id) continue;
    if (!hosts.has(id))
      hosts.set(id, {
        agent: who,
        generation: g,
        activation: turnId(id),
        start: null,
        end: null,
        queued: null,
        outcome: 'unknown',
      });
    const t = hosts.get(id);
    if (t.agent !== who) throw Error('actor conflict');
    if (kind === 'activation.queued') Object.assign(t, { queued: time, queueRef: ref });
    if (kind === 'activation.dispatched') {
      t.start = time;
      t.ref = ref;
      if (t.queueRef) link(t.queueRef, ref, 'queued-before-dispatch', 'activation');
    }
    if (['activation.settled', 'activation.failed', 'activation.cancelled'].includes(kind)) {
      t.end = time;
      t.outcome = kind.split('.')[1];
      if (t.ref) link(t.ref, ref, 'dispatch-before-terminal', 'activation');
    }
  }
  let lastSeq = -1;
  const frames = new Map(),
    projections = new Map();
  for (const [i, x] of seqs.entries()) {
    const seq = x.seq ?? i;
    if (!Number.isSafeInteger(seq)) throw Error('source position');
    if (seq !== lastSeq + 1) gaps.push('session sequence gap');
    lastSeq = seq;
    if (!x.agent?.id || !x.activation?.id) {
      const kind = [
        'message.received',
        'member.created',
        'turn.requested',
        'turn.settled',
        'slot.closed',
        'deadline.frozen',
        'deadline.notice',
      ].includes(x.kind)
        ? x.kind
        : 'other';
      add('session', seq, at(x), kind, {});
      continue;
    }
    const a = actor(agentKey(x.agent)),
      t = turnId(x.activation.id);
    const kind =
      x.type === 'event'
        ? [
            'native.tool',
            'native.turn',
            'native.effect',
            'agensh.reply.emitted',
            'agensh.native.command',
          ].includes(x.name)
          ? x.name
          : 'event'
        : ['input', 'session', 'call', 'result', 'final'].includes(x.type)
          ? x.type
          : 'other';
    const fields = { agent: a, generation: x.agent.generation, activation: t };
    if (kind === 'session') {
      fields.session = session(x.sessionId);
      sessions.set(scope(x), fields.session);
    }
    if (kind === 'native.tool') {
      const hash = sha(JSON.stringify([x.activation, x.data.nativeId]));
      if (!x.data.nativeId || nativeIds.has(key(scope(x), hash))) throw Error('ambiguous native identity');
      nativeIds.set(key(scope(x), hash), { id: x.data.nativeId, op: x.data.name, seq });
    }
    if (kind === 'call' || kind === 'result') {
      if (typeof x.id !== 'string' || !x.id) throw Error('missing call identity');
      fields.call = callId(frameKey(x));
    }
    if (kind === 'call') fields.op = opName(x.name);
    if (kind === 'result') fields.operation = opId(x.operationId);
    const ref = add('session', seq, at(x), kind, fields);
    if (kind === 'input') projections.set(t, ref);
    if (kind === 'result' || kind === 'call') {
      const k = frameKey(x),
        map = kind === 'call' ? frames : reply;
      if (map.has(k)) throw Error('duplicate call identity');
      map.set(k, { x, ref, seq, ...fields });
    }
  }
  const explicit = new Set();
  const seen = distinct(requests, (x) => key(x.agent, x.activation, x.exchange, x.attempt));
  for (const [i, r] of seen.entries()) {
    if (
      !r.exchange ||
      !r.agent ||
      !r.activation ||
      !Number.isInteger(r.attempt) ||
      r.attempt < 1 ||
      r.attempt > 3
    )
      throw Error('attempt identity');
    const generation = members.get(key(r.agent, r.activation)) ?? null;
    const who = generation ? actor(key(r.agent, generation)) : null;
    if (!generation) gaps.push('unmatched request context');
    const start = number(r.started) !== null ? r.started - origin : null;
    const end = start !== null && number(r.ended) !== null && r.ended >= r.started ? r.ended - origin : null;
    if (end === null) gaps.push('missing or reversed request end');
    if (start === null) gaps.push('missing request start');
    const actions = distinct(r.actions ?? [], (x) => x.id);
    for (const x of actions) explicit.add(key(r.agent, generation, r.activation, x.id));
    const fields = {
      agent: who,
      generation,
      activation: turnId(r.activation),
      exchange: exchange(key(r.agent, generation, r.activation, r.exchange)),
      attempt: r.attempt,
    };
    const ref = add('route', i + 1, start, 'provider.attempt', fields);
    if (end !== null) {
      const terminal = add('route-end', i + 1, end, 'provider.end', {
        ...fields,
        status: allowedStatus.has(r.status) ? r.status : 'unknown',
      });
      link(ref, terminal, 'attempt-before-end', 'exchange and attempt');
    }
    const input = number(r.usage?.input_tokens),
      cached = number(r.usage?.cached_tokens),
      output = number(r.usage?.output_tokens);
    if (cached !== null && (input === null || cached > input)) throw Error('invalid usage');
    attempts.push({
      run: program,
      ...fields,
      start,
      end,
      ref,
      status: allowedStatus.has(r.status) ? r.status : 'unknown',
      forwarded: typeof r.forwarded === 'boolean' ? r.forwarded : null,
      input,
      cached,
      output,
      usageMissing: input === null || output === null,
      actions: actions.length,
      charge: null,
    });
  }
  for (const [k, frame] of frames) {
    const { x, agent, activation, call, op, ref } = frame;
    const response = reply.get(k),
      bridge = nativeIds.get(k);
    if (response && response.seq <= frame.seq) throw Error('reversed call');
    if (!response) gaps.push('unmatched tool');
    if (bridge && (bridge.op !== x.name || bridge.seq >= frame.seq)) throw Error('bridge conflict');
    const end = response ? at(response.x) : null,
      start = at(x);
    if (response && delta(start, end) === null) gaps.push('unknown or reversed tool clock');
    const obj = versionObject(x);
    if (!bridge && program !== 'A') gaps.push('missing native mapping');
    const row = {
      run: program,
      agent,
      activation,
      generation: x.agent.generation,
      call,
      op,
      ref,
      operation: response?.operation ?? null,
      status: attestation(response?.x),
      start,
      end,
      duration: delta(start, end),
      object: obj ? object(key(...obj)) : null,
      kind: obj?.[0] ?? null,
      logical: op === 'other' ? 'unknown' : reads.has(shortName(op)) ? 'read' : 'write',
      committed: response?.x?.effect === 'committed',
      bridge: !!bridge,
      modelLink: !!bridge && explicit.has(key(x.agent.id, x.agent.generation, x.activation.id, bridge.id)),
    };
    if (response) link(ref, response.ref, 'call-before-reply', 'scoped call ID');
    if (bridge)
      link(
        [program, 'session', 1, bridge.seq].join('/'),
        ref,
        'native-before-call',
        'activation and native ID digest',
      );
    calls.push(row);
  }
  if (
    [...calls, ...attempts].some(
      (c) => !Array.from(hosts.values()).some((t) => t.activation === c.activation),
    )
  )
    gaps.push('missing host activation');
  if (record.source?.omitted) gaps.push('omitted facts');
  if ([...reply.keys()].some((k) => !frames.has(k))) gaps.push('orphan result');
  for (const [id, x] of hosts) {
    const actions = calls.filter((c) => c.activation === x.activation);
    if (actions.some((c) => c.agent !== x.agent)) throw Error('foreign activation');
    const upstream = attempts.filter((c) => c.activation === x.activation);
    if (upstream.some((c) => c.agent && c.agent !== x.agent)) throw Error('foreign request');
    const list = actions.filter((c) => c.op === 'team_list');
    const stream = actions.map((c) => (c.op === 'team_list' ? 'list' : 'other'));
    const complete = projections.has(x.activation) && !gaps.length && !!x.agent && x.end !== null;
    turns.push({
      ...x,
      duration: delta(x.start, x.end),
      dispatchWaitMs: delta(x.queued, x.start),
      input: projections.has(x.activation),
      tools: complete ? actions.length : null,
      observedCalls: actions.length,
      requests: upstream.length,
      usage: usage(upstream),
      list: complete ? list.length : null,
      maxList: complete ? burst({ stream, ioComplete: false })[0] : null,
      strictNoIO: null,
    });
  }
  // This is a temporal bracket only. No inference that the preceding
  // response caused an action, even when all call times are inside brackets.
  const brackets = [];
  if (clock === 'host-wall-ms') {
    for (const [id, rows] of side(attempts, (x) => x.activation)) {
      rows.sort((a, b) => a.start - b.start);
      for (const [i, r] of rows.entries()) {
        if (r.status !== 'completed' || r.end === null || !r.forwarded) continue;
        const end = rows[i + 1]?.start ?? turns.find((t) => t.activation === id)?.end;
        if (delta(r.end, end) === null) continue;
        const cohort = calls.filter((t) => t.activation === id && t.start >= r.end && t.start < end);
        brackets.push({ attempt: r.ref, calls: cohort.length });
      }
    }
  }
  const perAgent = side(turns, (t) => t.agent).map(([agent, rows]) => {
    const tools = calls.filter((c) => c.agent === agent),
      req = attempts.filter((a) => a.agent === agent);
    return {
      agent,
      turns: rows.length,
      requests: req.length,
      usage: usage(req),
      tools: tools.length,
      byOp: count(tools, (t) => t.op),
      requestWindows: windows(req, window),
      toolWindows: windows(tools, window),
      toolGaps: intervals(tools),
      operations: side(tools, (x) => x.op).map(([op, instances]) => ({
        op,
        count: instances.length,
        intervalMs: intervals(instances),
        windows: windows(instances, window),
      })),
    };
  });
  const repeats = gaps.length ? {} : repeatCounts(calls);
  const byOp = side(calls, (c) => c.op).map(([op, rows]) => ({
    op,
    longestInTurn: repeats[op] ?? null,
    count: rows.length,
    results: count(rows, (c) => c.status),
    latencyMs: stats(rows.map((c) => c.duration)),
    gapsMs: intervals(rows),
    windows: windows(rows, window),
  }));
  const listHist = {
    0: 0,
    1: 0,
    '2-4': 0,
    '5-9': 0,
    '10+': 0,
    unknown: 0,
    ...count(turns, (t) =>
      t.maxList === null
        ? 'unknown'
        : t.maxList <= 1
          ? String(t.maxList)
          : t.maxList < 5
            ? '2-4'
            : t.maxList < 10
              ? '5-9'
              : '10+',
    ),
  };
  const metrics = {
    spanMs: span,
    clockResolutionMs: 1,
    hostEpochs: unique(facts.map((f) => f.epoch)),
    nativeSequence: seqs.some((e) => e.seq === undefined) ? 'file-order' : 'source-seq',
    observedToolResults: count(calls, (c) => c.status),
    agentGenerations: count(perAgent, (x) => turns.find((t) => t.agent === x.agent)?.generation ?? 'unknown'),
    outstandingRequests: attempts.filter((x) => x.end === null).length,
    budgetTruncation: 'unknown',
    pureInferenceMs: null,
    clientQueueMs: null,
    criticalSavingsMs: null,
    windowMs: window,
    clock,
    outcome: ['completed', 'cancelled', 'expired', 'failed'].includes(record.report.outcome)
      ? record.report.outcome
      : 'unknown',
    execution: record.report.execution === 'stopped' ? 'stopped' : 'unknown',
    resources: record.report.resources === 'released' ? 'released' : 'unknown',
    omitted: number(record.source?.omitted),
    unresolved: record.report.unresolved?.length ?? null,
    gaps: [...new Set(gaps)],
    members: perAgent.length,
    sessions: unique([...sessions.values()].filter(Boolean)),
    turns: turns.length,
    zeroTools: turns.filter((t) => t.tools === 0).length,
    attempts: attempts.length,
    exchanges: unique(attempts.map((a) => a.exchange)),
    status: count(attempts, (x) => x.status),
    usage: usage(attempts),
    providerLatencyMs: stats(attempts.map((x) => delta(x.start, x.end))),
    actions: sum(attempts.map((a) => a.actions)),
    actionsPerAttempt: count(attempts, (a) => a.actions),
    calls: calls.length,
    bridged: calls.filter((c) => c.bridge).length,
    modelLinked: calls.filter((c) => c.modelLink).length,
    logical: count(calls, (c) => c.logical),
    committedReads: calls.filter((c) => c.logical === 'read' && c.committed).length,
    operations: unique(calls.map((c) => c.operation).filter(Boolean)),
    toolPerAttempt: fraction(calls.length, attempts.length),
    toolPerResponse: null,
    responseBrackets: brackets.length
      ? {
          samples: brackets.length,
          frequency: count(brackets, (x) => x.calls),
          coveredCalls: sum(brackets.map((x) => x.calls)),
        }
      : null,
    retries: attempts.filter((a) => a.attempt > 1).length,
    mirroredAttempts: requests.length - seen.length,
    shellOrNativeEffects: events.filter((e) => ['native.effect', 'agensh.native.command'].includes(e.kind))
      .length,
    git: count(filesHistory(decoded), (x) => (['fetch', 'push'].includes(x.kind) ? x.kind : 'other')),
    listHist: program === 'T' ? listHist : null,
    maxList:
      program === 'T' && turns.some((t) => t.maxList !== null)
        ? Math.max(...turns.map((t) => t.maxList ?? 0))
        : null,
    strictNoIO: null,
    objects: side(
      calls.filter((c) => c.object),
      (c) => c.object,
    ).map(([id, rows]) => {
      const intervals = concurrency(rows, window);
      const complete = intervals?.incomplete === 0;
      return {
        id,
        kind: rows[0].kind,
        calls: rows.length,
        members: unique(rows.map((x) => x.agent)),
        incomplete: intervals?.incomplete ?? rows.length,
        peakMembers: complete ? intervals.peakMembers : null,
        overlapMs: complete ? intervals.overlapMs : null,
      };
    }),
    perAgent,
    byOp,
    dispatchWaitMs: stats(turns.map((t) => t.dispatchWaitMs)),
    toolWindows: windows(calls, window),
    requestWindows: windows(attempts, window),
    active: concurrency(turns, window),
    upstream: concurrency(attempts, window),
  };
  return { metrics, turns, attempts, calls, events, edges };
}
function filesHistory(d) {
  return d.files?.['delivery.json']?.history ?? [];
}
