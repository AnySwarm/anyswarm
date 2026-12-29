import { createHash } from 'node:crypto';

const finite = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const id = (x) => typeof x === 'string' && x.length > 0;
const stable = (x) =>
  Array.isArray(x)
    ? '[' + x.map(stable).join(',') + ']'
    : x && typeof x === 'object'
      ? '{' +
        Object.keys(x)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + stable(x[k]))
          .join(',') +
        '}'
      : JSON.stringify(x);
export const digest = (value) => createHash('sha256').update(stable(value)).digest('hex');

function graph(steps, reduced) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 4096) return 'INVALID';
  const nodes = new Map();
  for (const step of steps) {
    if (!Array.isArray(step) || step.length !== 5) return 'INVALID';
    const [name, duration, parents, release, remove] = step;
    if (
      !id(name) ||
      nodes.has(name) ||
      !finite(duration) ||
      !finite(release) ||
      !finite(remove) ||
      remove > duration ||
      !Array.isArray(parents) ||
      parents.some((p) => !id(p)) ||
      new Set(parents).size !== parents.length
    )
      return 'INVALID';
    nodes.set(name, { duration: duration - (reduced ? remove : 0), parents, release });
  }
  if ([...nodes.values()].some((n) => n.parents.some((p) => !nodes.has(p)))) return 'INCONCLUSIVE';
  const pending = new Map([...nodes].map(([name, n]) => [name, n.parents.length]));
  const ready = [...pending].filter(([, n]) => n === 0).map(([name]) => name);
  const result = new Map();
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const name = ready[cursor],
      n = nodes.get(name);
    const start = Math.max(n.release, ...n.parents.map((p) => result.get(p).end));
    const end = start + n.duration;
    if (!finite(end)) return 'INVALID';
    result.set(name, { start, end });
    for (const [other, m] of nodes)
      if (m.parents.includes(name)) {
        pending.set(other, pending.get(other) - 1);
        if (pending.get(other) === 0) ready.push(other);
      }
  }
  return result.size === nodes.size ? result : 'INVALID';
}

/** Mathematical synthetic-vector evaluator. It does not certify a historical DAG. */
export function path(row) {
  if (!row || !id(row.target)) return 'INVALID';
  const before = graph(row.steps, false),
    after = graph(row.steps, true);
  if (typeof before === 'string') return before;
  if (typeof after === 'string') return after;
  if (!before.has(row.target)) return 'INCONCLUSIVE';
  const base = before.get(row.target).end,
    changed = after.get(row.target).end;
  return [base, changed, base - changed];
}
export function union({ spans } = {}) {
  if (
    !Array.isArray(spans) ||
    spans.some((x) => !Array.isArray(x) || x.length !== 2 || !x.every(finite) || x[1] < x[0])
  )
    return 'INVALID';
  let cursor = 0,
    total = 0;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, end - Math.max(cursor, start));
    cursor = Math.max(cursor, end);
  }
  return finite(total) ? total : 'INVALID';
}
export function opportunity(row) {
  if (!row || row.clockComparable !== true || row.gap !== false) return ['unknown', null];
  const { ready, observed, closed } = row;
  if (
    !finite(ready) ||
    !finite(closed) ||
    closed < ready ||
    (observed !== null && (!finite(observed) || observed < ready || observed > closed))
  )
    return ['invalid', null];
  if (row.rejected === true) return ['failed', null];
  return observed === null ? ['right-censored', closed - ready] : ['observed', observed - ready];
}
export function burst({ stream, ioComplete = true } = {}) {
  if (!Array.isArray(stream) || stream.some((x) => typeof x !== 'string')) return 'INVALID';
  let ordinary = 0,
    strict = 0,
    max = 0,
    maxStrict = 0;
  for (const item of stream) {
    if (item === 'list') {
      ordinary++;
      strict++;
    } else if (item === 'io') strict = 0;
    else ordinary = strict = 0;
    max = Math.max(max, ordinary);
    maxStrict = Math.max(maxStrict, strict);
  }
  return [max, ioComplete ? maxStrict : null];
}

const layers = new Map([
  ['object.ready/policy.eligible', 'rule'],
  ['native.queued/native.begin', 'native.queue'],
  ['host.queued/host.accepted', 'host.admission'],
  ['service.begin/service.end', 'service'],
  ['recipient.presented/recipient.confirmed', 'recipient.confirmation'],
]);
export function attribute({ from, to, gap = false } = {}) {
  if (!from || !to || gap || !id(from.run) || !id(from.clock) || from.clock !== to.clock)
    return { state: 'unknown', layer: null, durationMs: null };
  if (!finite(from.atMs) || !finite(to.atMs) || to.atMs < from.atMs)
    return { state: 'invalid', layer: null, durationMs: null };
  const keys = ['run', 'agent', 'generation', 'activation', 'operationId', 'object', 'version', 'recipient'];
  if (keys.some((k) => from[k] !== to[k])) return { state: 'unknown', layer: null, durationMs: null };
  const layer = layers.get(from.kind + '/' + to.kind);
  if (!layer || !id(from.id) || !id(to.id) || (!id(from.operationId) && !id(from.object)))
    return { state: 'unknown', layer: null, durationMs: null };
  return { state: 'known', layer, durationMs: to.atMs - from.atMs };
}

function fail(status, reason) {
  return { status, reason, modelRequests: 0, naturalSamples: 0 };
}
function validateTrace(trace, precision) {
  if (
    !trace ||
    !Array.isArray(trace.events) ||
    !Array.isArray(trace.nodes) ||
    !trace.nodes.length ||
    !trace.artifact ||
    !id(trace.run)
  )
    return fail('INCONCLUSIVE', 'trace, nodes or independent artifact unavailable');
  const events = new Map();
  for (const event of trace.events) {
    if (!event || !id(event.id) || events.has(event.id) || !finite(event.atMs) || !id(event.clock))
      return fail('INVALID', 'malformed or duplicate event');
    events.set(event.id, event);
  }
  const tuples = [];
  for (const node of trace.nodes) {
    const from = events.get(node.from),
      to = events.get(node.to);
    if (!from || !to || from.run !== trace.run || to.run !== trace.run || !Array.isArray(node.parents))
      return fail('INCONCLUSIVE', 'missing node boundaries');
    if (
      ['run', 'agent', 'generation', 'activation', 'operationId', 'object', 'version', 'recipient'].some(
        (k) => from[k] !== to[k],
      )
    )
      return fail('INCONCLUSIVE', 'node crosses identities');
    if (from.clock !== to.clock || from.clock !== trace.clock)
      return fail('INCONCLUSIVE', 'unrelated clocks');
    if (!finite(node.durationMs) || !finite(node.releaseMs) || !finite(node.removableWaitMs))
      return fail('INVALID', 'malformed node timing');
    if (Math.abs(to.atMs - from.atMs - node.durationMs) > precision)
      return fail('DIVERGED', 'node boundaries disagree with duration');
    if (node.releaseMs !== 0) {
      const release = events.get(node.releaseEvent);
      if (
        !release ||
        release.kind !== 'policy.release' ||
        release.clock !== trace.clock ||
        Math.abs(release.atMs - node.releaseMs) > precision
      )
        return fail('INCONCLUSIVE', 'unwitnessed release gate');
    }
    for (const parent of node.parents) {
      const witness = trace.dependencies?.find((d) => d.from === parent && d.to === node.id);
      const event = witness && events.get(witness.event);
      if (
        !event ||
        event.run !== trace.run ||
        event.kind !== 'dependency.verified' ||
        event.fromNode !== parent ||
        event.toNode !== node.id ||
        event.certainty !== 'hard'
      )
        return fail('INCONCLUSIVE', 'unwitnessed dependency');
    }
    if (node.removableWaitMs > 0) {
      const attributed = attribute({ from, to });
      if (attributed.state !== 'known' || attributed.layer !== node.cause)
        return fail('INCONCLUSIVE', 'unwitnessed removable wait');
    }
    tuples.push([node.id, node.durationMs, node.parents, node.releaseMs, 0]);
  }
  const computed = graph(tuples, false);
  if (typeof computed === 'string') return fail(computed, 'incomplete or invalid dependency graph');
  for (const node of trace.nodes) {
    const calculated = computed.get(node.id);
    if (
      Math.abs(calculated.start - events.get(node.from).atMs) > precision ||
      Math.abs(calculated.end - events.get(node.to).atMs) > precision
    )
      return fail('INCONCLUSIVE', 'baseline joins or endpoint not reproduced');
  }
  const artifact = trace.artifact,
    event = events.get(artifact.event);
  if (
    !event ||
    event.run !== trace.run ||
    event.kind !== 'artifact.verified' ||
    !id(artifact.version) ||
    artifact.version !== event.version ||
    artifact.recipient !== event.recipient ||
    !id(artifact.checkerDigest) ||
    typeof artifact.content !== 'string' ||
    !/^[a-f0-9]{64}$/.test(artifact.checkerDigest) ||
    !/^[a-f0-9]{64}$/.test(artifact.digest)
  )
    return fail('INCONCLUSIVE', 'artifact witness incomplete');
  if (createHash('sha256').update(artifact.content).digest('hex') !== artifact.digest)
    return fail('INVALID', 'artifact bytes do not match digest');
  const produced = events.get(artifact.producedBy);
  if (
    !produced ||
    event.sourceEvent !== produced.id ||
    produced.recipient !== event.recipient ||
    produced.version !== artifact.version
  )
    return fail('INCONCLUSIVE', 'artifact not linked to its producer');
  if (digest(artifact.checker) !== artifact.checkerDigest)
    return fail('INVALID', 'checker descriptor does not match its digest');
  try {
    if (
      artifact.checker?.kind !== 'json-equals' ||
      stable(JSON.parse(artifact.content)) !== stable(artifact.checker.expected)
    )
      return fail('DIVERGED', 'independent JSON checker failed');
  } catch {
    return fail('INVALID', 'artifact cannot be decoded');
  }
  return { events, computed };
}

/** Validates supplied fixed traces and computes one observed wait intervention. No I/O occurs. */
export function replay(selection, source = undefined) {
  try {
    return evaluateReplay(selection, source);
  } catch {
    return fail('INVALID', 'malformed replay structure');
  }
}
function evaluateReplay(selection, source) {
  if (!selection || selection.schema !== 1 || selection.traffic !== 'controlled')
    return fail('BLOCKED', 'only controlled offline replay is supported');
  if (
    !finite(selection.precisionMs) ||
    selection.precisionMs > 1 ||
    !id(selection.target) ||
    !selection.change ||
    !id(selection.change.cause) ||
    !finite(selection.change.reductionMs)
  )
    return fail('INVALID', 'malformed replay selection');
  if (!['synthetic', 'historical'].includes(selection.origin?.kind))
    return fail('INCONCLUSIVE', 'origin unavailable');
  if (selection.origin.kind === 'historical') {
    if (!source || !Array.isArray(source.events) || digest(source.events) !== selection.origin.datasetDigest)
      return fail('INCONCLUSIVE', 'verified source dataset binding unavailable');
    const raw = new Map(source.events.map((e) => [e.id, e]));
    if (
      !Array.isArray(selection.origin.selectedEventIds) ||
      !selection.origin.selectedEventIds.length ||
      selection.baseline?.events.some(
        (e) => !selection.origin.selectedEventIds.includes(e.id) || stable(raw.get(e.id)) !== stable(e),
      )
    )
      return fail('INCONCLUSIVE', 'selected trace does not match its source');
  }
  const base = validateTrace(selection.baseline, selection.precisionMs);
  if (base.status) return base;
  const changed = validateTrace(selection.candidate, selection.precisionMs);
  if (changed.status) return changed;
  const baseline = selection.baseline,
    candidate = selection.candidate;
  if (
    baseline.run !== candidate.run ||
    baseline.clock !== candidate.clock ||
    stable(baseline.workload) !== stable(candidate.workload) ||
    !Array.isArray(baseline.workload) ||
    !baseline.workload.length
  )
    return fail('DIVERGED', 'workload or clock changed');
  const withoutTime = (e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'atMs'));
  if (
    stable(baseline.events.map(withoutTime)) !== stable(candidate.events.map(withoutTime)) ||
    stable(baseline.dependencies) !== stable(candidate.dependencies) ||
    stable(baseline.artifact) !== stable(candidate.artifact)
  )
    return fail('DIVERGED', 'identity, dependency, result or evidence changed');
  if (baseline.nodes.length !== candidate.nodes.length || !base.computed.has(selection.target))
    return fail('INCONCLUSIVE', 'target or matching graph unavailable');
  let removed = 0;
  const tuples = [];
  for (let n = 0; n < baseline.nodes.length; n++) {
    const b = baseline.nodes[n],
      a = candidate.nodes[n];
    const exceptDuration = (node) =>
      Object.fromEntries(Object.entries(node).filter(([k]) => k !== 'durationMs'));
    if (stable(exceptDuration(b)) !== stable(exceptDuration(a)))
      return fail('DIVERGED', 'arrival, dependency, identity or rule gate changed');
    const delta = b.durationMs - a.durationMs;
    if (delta < 0 || delta > b.removableWaitMs || (delta > 0 && b.cause !== selection.change.cause))
      return fail('DIVERGED', 'intervention changes an unselected factor');
    removed += delta;
    tuples.push([b.id, b.durationMs, b.parents, b.releaseMs, delta]);
  }
  if (removed !== selection.change.reductionMs)
    return fail('DIVERGED', 'requested intervention not reproduced');
  const result = path({ steps: tuples, target: selection.target });
  if (typeof result === 'string') return fail(result, 'graph cannot support the intervention');
  if (Math.abs(result[1] - changed.computed.get(selection.target).end) > selection.precisionMs)
    return fail('DIVERGED', 'candidate endpoint does not match intervention');
  if (baseline.artifact.producedBy !== baseline.nodes.find((n) => n.id === selection.target)?.to)
    return fail('INCONCLUSIVE', 'artifact is not produced by the target');
  const changedArtifactTime = changed.events.get(candidate.artifact.event).atMs;
  if (Math.abs(changedArtifactTime - result[1]) > selection.precisionMs)
    return fail('INCONCLUSIVE', 'candidate artifact does not match its endpoint');
  const artifactTime = base.events.get(baseline.artifact.event).atMs;
  if (Math.abs(artifactTime - result[0]) > selection.precisionMs)
    return fail('INCONCLUSIVE', 'artifact version is not tied to target endpoint');
  return {
    status: 'MATCHED',
    traffic: 'controlled',
    origin: selection.origin.kind,
    baselineEndMs: result[0],
    candidateEndMs: result[1],
    potentialSavingMs: result[2],
    sourceWaitReductionMs: removed,
    modelRequests: 0,
    naturalSamples: 0,
    limitations: [
      'This is a fixed-trace temporal intervention.',
      'It cannot predict a model changing its decisions.',
    ],
  };
}
