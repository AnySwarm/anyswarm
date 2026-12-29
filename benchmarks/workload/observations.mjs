// Domain observations use bounded intervals on the original host clock.
// The interval preceding a call is not evidence of request parentage.
export function researchDemand({ calls, attempts, turns }) {
  const reads = calls.filter((c) => c.op === 'research_source');
  const first = [];
  for (const c of reads) {
    if (first.some((row) => c.agent === row.agent)) continue;
    const before = attempts
      .filter(
        (r) =>
          r.agent === c.agent &&
          r.activation === c.activation &&
          r.forwarded &&
          r.end !== null &&
          r.end <= c.start,
      )
      .sort((a, b) => b.end - a.end)[0];
    const turn = turns.find((t) => t.activation === c.activation);
    first.push({
      agent: c.agent,
      activation: c.activation,
      turnStart: turn?.start,
      turnEnd: turn?.end,
      precedingStart: before?.start ?? null,
      precedingEnd: before?.end ?? null,
      handler: c.start,
      reply: c.end,
    });
  }
  const [a, b] = first;
  const overlap = (x, y, u, v) =>
    [x, y, u, v].every(Number.isFinite) && y >= x && v >= u
      ? Math.max(0, Math.min(y, v) - Math.max(x, u))
      : null;
  if (!a || !b) return { status: 'INCONCLUSIVE' };
  return {
    first,
    firstDistinctPair: {
      turnOverlapMs: overlap(a.turnStart, a.turnEnd, b.turnStart, b.turnEnd),
      providerOverlapMs: overlap(a.precedingStart, a.precedingEnd, b.precedingStart, b.precedingEnd),
      handlerStartDeltaMs:
        Number.isFinite(b.handler) && Number.isFinite(a.handler) ? b.handler - a.handler : null,
      handlerOverlapMs: overlap(a.handler, a.reply, b.handler, b.reply),
    },
    requestedBeforeSerialization: null,
    criticalSavingsMs: null,
    status: 'INCONCLUSIVE',
  };
}
export function teamGraph(files) {
  const { run, state } = files['delivery.json'] ?? {};
  if (!run?.events || !state?.tasks) return null;
  const graph = state.tasks.find((t) => t.id === 'summary');
  if (graph?.depends?.length !== 2 || new Set(graph.depends).size !== 2) return null;
  function edge(name, task, status) {
    for (const c of run.events) {
      if (c.type !== 'call' || c.name !== name || c.arguments.task !== task) continue;
      const r = run.events.find(
        (r) =>
          r.type === 'result' &&
          r.id === c.id &&
          r.agent.id === c.agent.id &&
          r.agent.generation === c.agent.generation &&
          r.activation.id === c.activation.id &&
          r.seq > c.seq &&
          r.ok &&
          r.value?.status === status,
      );
      if (r && Number.isFinite(c.at) && r.at >= c.at) return [c.at - run.startedAt, r.at - run.startedAt];
    }
  }
  const completed = graph.depends.map((t) => edge('team_complete', t, 'completed'));
  const claim = edge('team_claim', graph.id, 'claimed'),
    summary = edge('team_complete', graph.id, 'completed');
  const delivery = edge('team_deliver', undefined, 'completed');
  if (completed.some((x) => !x) || !claim || !summary || !delivery) return null;
  const gate = [0, 1].map((i) => Math.max(...completed.map((x) => x[i])));
  if (claim[0] < gate[1] || summary[0] < claim[1] || delivery[0] < summary[1]) return null;
  return {
    completed,
    gate,
    claim,
    summary,
    delivery,
    afterBothRepliesToClaimMs: claim[0] - gate[1],
    cause: 'unknown',
    savingsMs: null,
  };
}
export function admissionControl(files) {
  const r = files['delivery.json']?.run;
  if (!r || r.clockSpeed !== 1 || !Number.isFinite(r.startedAt) || !Number.isFinite(r.admissionCutoff))
    return null;
  const cutoff = r.admissionCutoff - r.startedAt;
  const requests = r.events
    .filter((e) => e.type === 'call' && e.name === 'retire')
    .map((e) => e.at - r.startedAt);
  if (!requests.every(Number.isFinite)) return null;
  return {
    retireMs: requests,
    cutoffMs: cutoff,
    eligibleAtRequest: requests.filter((x) => x < cutoff).length,
    // Reducing only time after a request cannot move it ahead of the cutoff.
    earliestPossibleMs: requests.length ? Math.min(...requests) : null,
    postRequestLatencyMs: null,
  };
}

// Re-evaluate only the historical admission predicate. Granting all
// post-declaration steps zero elapsed time is an optimistic bound. It is
// never a substitute for an executable task-level replay.
export function admissionBound(row) {
  const gap = { status: 'INCONCLUSIVE', scope: 'admission-only', savingsMs: null };
  if (row?.program !== 'A' || row.witness?.status !== 'PASS' || !row.detail) return gap;
  const steps = row.witness.handoffs.filter((x) => x.object.startsWith('retirement-'));
  const { cutoffMs, retireMs } = row.detail;
  if (
    !Number.isSafeInteger(cutoffMs) ||
    !steps.length ||
    steps.length !== retireMs.length ||
    steps.some(
      (x, i) =>
        x.declaredAtMs !== retireMs[i] ||
        !Number.isSafeInteger(x.declarationToSettledMs) ||
        !Number.isSafeInteger(x.settledToClosedMs) ||
        x.declarationToSettledMs < 0 ||
        x.settledToClosedMs < 0 ||
        x.successorObserved !== false ||
        x.declaredAtMs < cutoffMs,
    )
  )
    return gap;
  return {
    ...gap,
    status: 'BOUND',
    eligibility: 'strict-before-cutoff',
    cutoffMs,
    opportunities: steps.length,
    eligibleWithInstantPostDeclaration: steps.filter((x) => x.declaredAtMs < cutoffMs).length,
    unchanged: ['observed retirement time', 'member generation', 'cutoff', 'retirement order'],
    excluded: [
      'pre-declaration delay',
      'new decisions',
      'early admission',
      'handover duration',
      'final artifact impact',
    ],
  };
}
