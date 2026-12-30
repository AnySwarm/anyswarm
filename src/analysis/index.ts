// This public entry point is deliberately independent of the runtime and filesystem.
// Decoding or verifying data must never load an adapter or re-execute a Program.
import type { Fact, Json, RecordReader, Report, SafetyEnvelope } from '../contracts/sdk.js';
export type { Fact, RecordReader, Report } from '../contracts/sdk.js';

interface RecordV1 {
  schemaVersion: number;
  runId: string;
  programVersion: string;
  capabilities: string[];
  blindSpots: string[];
  limits: SafetyEnvelope;
  source: { name: string; epoch: number; first: number; last: number; omitted: number };
  facts: Fact[];
  edges: number;
  report?: Report;
}

function fields(fact: Fact): Record<string, Json> {
  return fact.data && typeof fact.data === 'object' && !Array.isArray(fact.data)
    ? (fact.data as Record<string, Json>)
    : {};
}

function activationCount(usage: Json | undefined): number | undefined {
  if (!usage || typeof usage !== 'object' || !('activations' in usage)) return;
  const n = usage.activations;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

// A missing cached report is not an instruction to retry. Keep known counters and
// label all unverifiable outcomes as such. Availability of facts is checked separately.
function recoverSummary(record: RecordV1): Report {
  const usage: Record<string, number | null> = { activations: 0, cost: null };
  let outcome: Report['outcome'] = 'failed';
  let result: Json = null;
  for (const fact of record.facts) {
    const data = fields(fact);
    if (fact.kind === 'run.closing') {
      const value = data.outcome;
      if (value === 'completed' || value === 'expired' || value === 'cancelled') outcome = value;
      if (typeof data.changeId === 'string') result = { changeId: data.changeId };
    }
    if (fact.kind === 'activation.dispatched') usage.activations = (usage.activations ?? 0) + 1;
    if (fact.kind === 'usage.reported') {
      // Retention can remove earlier dispatches. A cumulative reading covers them
      // without double-counting dispatches still present in the observed suffix.
      const total = activationCount(data);
      if (total !== undefined) usage.activations = Math.max(usage.activations ?? 0, total);
      // Usage events are cumulative, with null representing unavailable provider accounting.
      for (const key of ['attempts', 'inputTokens', 'outputTokens', 'cost', 'tokens']) {
        if (typeof data[key] === 'number' || data[key] === null) usage[key] = data[key];
      }
    }
  }
  return {
    runId: record.runId,
    outcome,
    result,
    execution: 'unknown',
    resources: 'pending',
    artifacts: 'incomplete',
    evidence: 'partial',
    unresolved: ['missing report'],
    usage,
  };
}

function grantSet(value: Json): Set<string> | undefined {
  if (!Array.isArray(value)) return;
  const result = new Set<string>();
  for (const grant of value) {
    if (typeof grant?.topic !== 'string' || !Array.isArray(grant.ops)) return;
    for (const op of grant.ops) {
      if (typeof op !== 'string') return;
      result.add(JSON.stringify([grant.topic, op]));
    }
  }
  return result;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

// A cached verdict or evidence flag cannot stand in for the fields it describes.
// Keep partial records readable and let provable violations take precedence over gaps.
function completeReport(report: Report | undefined) {
  return report && report.evidence === 'complete' && Object.hasOwn(report, 'result') &&
    ['completed', 'failed', 'expired', 'cancelled'].includes(report.outcome) &&
    ['stopped', 'unknown'].includes(report.execution) &&
    ['released', 'retained', 'pending'].includes(report.resources) &&
    ['published', 'incomplete', 'na'].includes(report.artifacts) && strings(report.unresolved) &&
    activationCount(report.usage) !== undefined;
}

function validFact(fact: Fact) {
  const { subject } = fact;
  return typeof fact.id === 'string' && !!fact.id && !!fact.kind &&
    typeof fact.cursor === 'string' && !!fact.cursor &&
    typeof fact.at === 'string' && Number.isFinite(Date.parse(fact.at)) &&
    [fact.actorId, fact.operationId, fact.attemptId].every(id => id === undefined || (typeof id === 'string' && !!id)) &&
    (subject === undefined || (subject && typeof subject.id === 'string' && !!subject.id &&
      ['run', 'agent', 'activation', 'medium', 'subscription'].includes(subject.kind) &&
      Number.isSafeInteger(subject.generation) && subject.generation > 0)) &&
    Object.hasOwn(fact, 'data');
}

function validLimits(limits: SafetyEnvelope) {
  const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647;
  return limits && nonnegative(limits.maxRedeliveries) && nonnegative(limits.maxSubscriptions) &&
    [limits.maxMembers, limits.maxActivations, limits.maxConcurrent, limits.maxQueue, limits.turnMs, limits.deadlineMs]
      .every(n => nonnegative(n) && n > 0);
}

function verify(record: RecordV1): ReturnType<RecordReader['verify']> {
  const gaps = new Set<string>();
  const violations = new Set<string>();
  const { limits, source, facts, report } = record;
  if (record.schemaVersion !== 1) return { verdict: 'inconclusive', gaps: ['unknown schema'] };
  if (source?.name !== 'core' || source.first !== 1 || source.omitted !== 0 || source.last !== facts.length) {
    gaps.add('source coverage');
  }
  if (!completeReport(report) || report?.runId !== record.runId) gaps.add('incomplete report');
  if (!validLimits(limits)) gaps.add('missing limits');
  if (!record.runId || typeof record.programVersion !== 'string' || !strings(record.capabilities) ||
      !strings(record.blindSpots) || !Number.isSafeInteger(source?.epoch) || source.epoch < 1)
    gaps.add('missing record metadata');

  const seen = new Set<string>();
  const outstanding = new Set<string>();
  const pending = new Set<string>();
  const sessions = new Set<string>();
  const operations = new Set<string>();
  const commits = new Map<string, string>();
  const bindings = new Map<string, { version: number; grants?: Set<string> }>();
  const subscriptions = new Map<string, { actor: string; binding: string; topic: Json; version?: number }>();
  const latestCommit = new Map<string, string>();
  const latestSubscription = new Map<string, string>();
  const latestRead = new Map<string, string>();
  const dispatchFacts = new Map<string, string>();
  const cancelled = new Set<string>();
  const dispatched = new Set<string>();
  const accepted = new Set<string>();
  const live = new Map<string, string>();
  let opened = false;
  let closing: Fact | undefined;
  let terminalCount: number | undefined;
  let closed = false;
  let previous = 0;
  let edges = 0;
  for (const f of facts) {
    const data = fields(f);
    if (f.seq !== previous + 1 || f.epoch !== source?.epoch || f.source !== 'core' || f.runId !== record.runId) {
      // A missing event could have been a release or grant. Do not invent a violation.
      gaps.add('missing source sequence');
      live.clear();
      latestRead.clear();
      latestSubscription.clear();
      latestCommit.clear();
      pending.clear();
      bindings.clear();
    }
    previous = f.seq;
    if (!validFact(f)) gaps.add('incomplete fact');
    if (!strings(f.causes)) gaps.add('missing causes');
    else {
      edges += f.causes.length;
      for (const id of f.causes) if (!seen.has(id)) gaps.add('unresolved cause');
    }
    if (!f.id || seen.has(f.id)) gaps.add('fact identity');
    seen.add(f.id);
    const id = f.subject?.id;
    const agent = f.actorId;
    // Counts and backwards references alone cannot detect a substituted parent.
    const requireCause = (parent: string | undefined, label: string) => {
      if (!parent || !f.causes?.includes(parent)) gaps.add('missing ' + label);
    };
    if (f.kind === 'evidence.gap') gaps.add('reported gap');
    if (id) {
      if (f.kind === 'allocation.requested' || f.kind === 'medium.mounted') outstanding.add(id);
      if (f.kind === 'agent.ready') sessions.add(id);
      if (f.kind === 'agent.stopped') sessions.delete(id);
      if (f.kind === 'resource.pending') pending.add(id);
      if (f.kind === 'resource.released' || f.kind === 'medium.disconnected') {
        if (!outstanding.delete(id)) gaps.add('missing resource owner');
        pending.delete(id);
      }
    }
    if (f.kind === 'run.open') {
      if (closing || opened) violations.add('invalid run opening');
      opened = true;
    }
    if (f.kind === 'run.closing') {
      if (closing) violations.add('duplicate closing decision');
      if (typeof data.changeId === 'string') {
        requireCause(commits.get(data.changeId), 'result commit');
        const result = report?.result;
        if (!result || typeof result !== 'object' || !('changeId' in result)) gaps.add('missing result reference');
        else if (result.changeId !== data.changeId) violations.add('changed result');
        if (data.outcome !== 'completed') violations.add('invalid result outcome');
      }
      if (report && data.outcome && report.outcome !== data.outcome) violations.add('changed outcome');
      closing = f;
    }
    if (f.kind === 'usage.reported' && closing) {
      terminalCount = activationCount(data);
    }
    if (f.kind === 'run.closed') {
      requireCause(closing?.id, 'closing decision');
      if (closing && data.outcome && data.outcome !== fields(closing).outcome) violations.add('changed outcome');
      if (closing && data.changeId !== undefined && data.changeId !== fields(closing).changeId)
        violations.add('changed result');
      if (closed) violations.add('duplicate terminal event');
      closed = true;
    }
    if (f.kind === 'binding.changed' && id && typeof data.version === 'number') {
      const key = JSON.stringify([id, data.mediumId]);
      if (data.version <= (bindings.get(key)?.version ?? 0)) violations.add('invalid binding version');
      const grants = grantSet(data.grants);
      if (!grants) gaps.add('missing grants');
      bindings.set(key, { version: data.version, grants });
    }
    if (agent && agent !== 'host' && (f.kind === 'medium.committed' || f.kind === 'medium.read')) {
      const activation = live.get(agent);
      requireCause(activation && dispatchFacts.get(activation), 'active dispatch');
      if (f.kind === 'medium.read') latestRead.set(agent, f.id);
      else if (latestRead.has(agent)) requireCause(latestRead.get(agent), 'prior read');
    }
    if (f.kind === 'medium.committed') {
      if (closing) violations.add('managed commit after closing');
      if (!f.operationId) gaps.add('missing commit identity');
      else {
        if (operations.has(f.operationId)) violations.add('duplicate commit');
        operations.add(f.operationId);
      }
      if (typeof data.changeId === 'string') {
        if (commits.has(data.changeId)) violations.add('duplicate change');
        commits.set(data.changeId, f.id);
        latestCommit.set(JSON.stringify([id, data.topic]), f.id);
      }
      const current = bindings.get(JSON.stringify([agent, id]));
      if (current === undefined && (agent !== 'host' || data.grantVersion !== 0)) {
        gaps.add('missing grant history');
      }
      if (current !== undefined && current.version !== data.grantVersion) {
        if (typeof data.grantVersion === 'number') violations.add('stale binding');
        else gaps.add('missing grant version');
      }
      if (current?.grants) {
        if (typeof data.op !== 'string' || typeof data.topic !== 'string') gaps.add('missing commit operation');
        else if (!current.grants.has(JSON.stringify([data.topic, data.op]))) violations.add('unauthorized commit');
      }
    }
    if (f.kind === 'medium.read' && Array.isArray(data.changeIds)) {
      for (const change of data.changeIds) {
        const commit = typeof change === 'string' && commits.get(change);
        if (!commit || !f.causes?.includes(commit)) gaps.add('missing read source');
      }
    }
    if (id && (f.kind.startsWith('subscription.') || f.kind === 'wake.eligible')) {
      if (f.kind === 'wake.eligible') {
        requireCause(latestCommit.get(JSON.stringify([data.mediumId, data.topic])), 'wake source');
        requireCause(latestSubscription.get(id), 'wake subscription');
      }
      latestSubscription.set(id, f.id);
    }
    if (f.kind === 'subscription.created' && id && agent) {
      subscriptions.set(id, {
        actor: agent,
        topic: data.topic,
        binding: JSON.stringify([agent, data.mediumId]),
        version: typeof data.grantVersion === 'number' ? data.grantVersion : undefined,
      });
    }
    if (f.kind === 'subscription.cancelled' && id) cancelled.add(id);
    if (f.kind === 'activation.dispatched') {
      if (!opened) gaps.add('missing opening');
      if (closing) violations.add('dispatch after closing');
      if (!id || !agent) {
        gaps.add('missing dispatch identity');
        continue;
      }
      if (dispatched.has(id)) violations.add('duplicate dispatch');
      if (live.has(agent)) violations.add('overlapping member activations');
      dispatchFacts.set(id, f.id);
      latestRead.delete(agent);
      dispatched.add(id);
      live.set(agent, id);
      if (live.size > limits?.maxConcurrent || dispatched.size > limits?.maxActivations)
        violations.add('activation limit');
      if (data.trigger === 'change') {
        const subId = data.subscriptionId;
        const sub = typeof subId === 'string' ? subscriptions.get(subId) : undefined;
        if (!sub || typeof subId !== 'string') gaps.add('missing subscription');
        else {
          requireCause(latestSubscription.get(subId), 'wake reason');
          if (cancelled.has(subId) || sub.actor !== agent) violations.add('unauthorized wake');
          const current = bindings.get(sub.binding);
          if (!current || sub.version === undefined) gaps.add('missing wake grant');
          else if (current.version !== sub.version) violations.add('stale wake grant');
          if (typeof sub.topic !== 'string') gaps.add('missing subscription topic');
          else if (
            current?.grants &&
            !['read', 'subscribe'].every(op => current.grants!.has(JSON.stringify([sub.topic, op])))
          ) {
            violations.add('unauthorized subscription');
          }
        }
      }
    }
    if (f.kind === 'activation.accepted') {
      if (!id || !agent || !dispatched.has(id)) gaps.add('acceptance without dispatch');
      else {
        if (live.get(agent) !== id || accepted.has(id) || data.dispatch !== 'accepted')
          violations.add('invalid activation acceptance');
        requireCause(dispatchFacts.get(id), 'executor acceptance');
        accepted.add(id);
      }
    }
    // Older archives predate dispatch outcomes. Only check explicit claims.
    if (
      id &&
      ['activation.settled', 'activation.failed', 'activation.cancelled', 'activation.unknown'].includes(f.kind) &&
      data.dispatch !== undefined
    ) {
      if (data.dispatch === 'accepted' && !accepted.has(id)) gaps.add('missing executor acceptance');
      if (
        (data.dispatch === 'rejected' && (f.kind !== 'activation.failed' || !dispatched.has(id))) ||
        (data.dispatch !== 'accepted' && accepted.has(id)) ||
        !['accepted', 'rejected', 'unknown'].includes(String(data.dispatch))
      ) violations.add('contradictory dispatch result');
    }
    if (
      agent &&
      ['activation.settled', 'activation.failed', 'activation.cancelled'].includes(f.kind) &&
      live.get(agent) === id
    )
      live.delete(agent);
  }
  // Missing dispatches can explain a larger cumulative total only if history is incomplete.
  const complete = !gaps.has('source coverage') && !gaps.has('missing source sequence') && !gaps.has('reported gap');
  if (report?.inventory?.projects !== undefined) {
    const projects = report.inventory.projects;
    if (!Array.isArray(projects)) violations.add('invalid project inventory');
    else for (const p of projects) {
      if (!p || typeof p.id !== 'string' || !strings(p.users) || !['managed', 'borrowed'].includes(p.kind) ||
        !['pending', 'preserved'].includes(p.state) ||
        (p.state === 'pending' && (report.resources !== 'pending' || !report.unresolved?.includes(p.id))) ||
        (p.state === 'preserved' && (p.users.length || report.unresolved?.includes(p.id))))
        violations.add('inconsistent project inventory');
    }
  }
  if (report?.resources === 'released') {
    if (outstanding.size) gaps.add('missing release');
    if (pending.size) violations.add('pending resource reported released');
  }
  if (report?.execution === 'stopped' && sessions.size) gaps.add('missing stop');
  const reported = activationCount(report?.usage);
  for (const count of [reported, terminalCount]) {
    if (count === undefined) gaps.add('missing activation count');
    else if (count < dispatched.size || (complete && count !== dispatched.size)) violations.add('activation count');
  }
  if (reported !== undefined && terminalCount !== undefined && reported !== terminalCount)
    violations.add('inconsistent usage');
  if (record.edges !== edges) gaps.add('causal coverage');
  if (!closing || !closed) gaps.add('missing terminal decision');
  if (live.size && report?.execution === 'stopped') gaps.add('missing activation end');
  return {
    verdict: violations.size ? 'violated' : gaps.size ? 'inconclusive' : 'consistent',
    gaps: [...violations, ...gaps],
  };
}

export function openRecord(bytes: Uint8Array): RecordReader {
  let record: RecordV1;
  try {
    record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
      typeof record?.runId !== 'string' ||
      !Array.isArray(record.facts) ||
      !record.facts.every(f => f && typeof f.kind === 'string' && (!f.causes || Array.isArray(f.causes)))
    )
      throw Error();
  } catch {
    throw Object.assign(new Error('Invalid AnySwarm record'), { code: 'INVALID', retryable: false });
  }
  if (
    (record.report && record.report.runId !== record.runId) ||
    record.facts.some(f => f.runId !== record.runId || (f.subject && f.subject.run !== record.runId))
  )
    throw Object.assign(new Error('Record contains multiple Run identities'), { code: 'CONFLICT', retryable: false });
  return {
    report: () => structuredClone(record.report ?? recoverSummary(record)),
    *history(filter = {}) {
      for (const fact of record.facts) {
        if (
          (filter.kind === undefined || fact.kind === filter.kind) &&
          (filter.actorId === undefined || fact.actorId === filter.actorId) &&
          (filter.operationId === undefined || fact.operationId === filter.operationId)
        )
          yield structuredClone(fact);
      }
    },
    verify: () => verify(record),
  };
}
