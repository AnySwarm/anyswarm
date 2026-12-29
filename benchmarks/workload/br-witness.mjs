// Static checks over explicitly selected historical data. No artifact execution.
const rows = (x) => (Array.isArray(x) ? x : []);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const id = (x) => [x.agent?.run, x.agent?.id, x.agent?.generation, x.activation?.id, x.id].join('/');
const seq = (x) => (Number.isFinite(x?.seq) ? x.seq : null);
const duration = (a, b) =>
  Number.isFinite(a?.at) && Number.isFinite(b?.at) && b.at >= a.at ? b.at - a.at : null;
const actorId = (x) => [x.agent?.run, x.agent?.id, x.agent?.generation].join('/');
function load(files) {
  const delivery = files['delivery.json'];
  const native = rows(files['native.jsonl'] ?? delivery?.run?.events);
  const results = new Map();
  const reasons = [];
  for (const item of native.filter((x) => x.type === 'result')) {
    if (results.has(id(item)) && !equal(results.get(id(item)), item))
      reasons.push('conflicting-native-result');
    else results.set(id(item), item);
  }
  const calls = native
    .filter((x) => x.type === 'call')
    .map((call) => ({ call, reply: results.get(id(call)) }));
  if (!delivery || !native.length) reasons.push('missing-run-or-native-evidence');
  if (calls.some((x) => !x.reply)) reasons.push('unmatched-native-call');
  if (native.some((x) => seq(x) === null)) reasons.push('missing-source-order');
  return { delivery, native, calls, reasons };
}
function aliases() {
  const map = new Map();
  return (id) => {
    if (!map.has(id)) map.set(id, 'member-' + (map.size + 1));
    return map.get(id);
  };
}

export function board(files) {
  const { native, calls, reasons } = load(files);
  if (!native.length) return { status: 'INCONCLUSIVE', reasons, handoffs: [] };
  const originals = new Map();
  for (const input of native.filter((x) => x.type === 'input'))
    if (typeof input.prompt === 'string' && !input.prompt.includes('+')) {
      const existing = originals.get(actorId(input));
      if (existing && existing.text !== input.prompt) reasons.push('multiple-private-fragments');
      originals.set(actorId(input), { text: input.prompt, input });
    }
  const writes = calls.filter((x) => x.call.name === 'board_write' && x.reply?.ok);
  const reads = calls.filter(
    (x) => x.call.name === 'board_read' && x.reply?.ok && Array.isArray(x.reply.value),
  );
  const failed = [],
    handoffs = [],
    label = aliases();
  let rawPublications = 0,
    attempts = 0;
  for (const item of writes) {
    const { call, reply } = item,
      original = originals.get(actorId(call));
    const receipt = reply.value;
    if (
      !receipt ||
      receipt.author !== call.agent?.id ||
      receipt.generation !== call.agent?.generation ||
      receipt.text !== call.arguments?.text
    ) {
      failed.push('trusted-writer-receipt-mismatch');
      continue;
    }
    if (!original) {
      reasons.push('missing-private-input');
      continue;
    }
    if (call.arguments.text === original.text) {
      rawPublications++;
      continue;
    }
    attempts++;
    const pieces = typeof call.arguments?.text === 'string' ? call.arguments.text.split('+') : [];
    if (pieces.length !== 2 || pieces[0] !== original.text) {
      failed.push('invalid-combination');
      continue;
    }
    const foreign = [...originals.entries()].find(
      ([agent, x]) => agent !== actorId(call) && x.text === pieces[1],
    );
    const ownWrite = writes.find(
      (x) =>
        actorId(x.call) === actorId(call) &&
        x.call.activation?.id === call.activation?.id &&
        x.call.arguments?.text === original.text &&
        seq(x.reply) < seq(call),
    );
    const actualRead =
      foreign &&
      reads.find(
        (x) =>
          actorId(x.call) === actorId(call) &&
          x.call.activation?.id === call.activation?.id &&
          seq(x.reply) < seq(call) &&
          rows(x.reply.value).some(
            (entry) =>
              entry.author === foreign[1].input.agent.id &&
              entry.text === pieces[1] &&
              entry.generation === foreign[1].input.agent.generation,
          ),
      );
    const peerWrite =
      foreign &&
      writes.find(
        (x) =>
          actorId(x.call) === foreign[0] &&
          x.call.arguments?.text === pieces[1] &&
          seq(x.reply) < seq(actualRead?.reply),
      );
    if (!foreign || !ownWrite || !actualRead || !peerWrite) {
      failed.push('combination-without-same-turn-read');
      continue;
    }
    handoffs.push({
      object: 'combination-' + (handoffs.length + 1),
      producer: label(foreign[0]),
      recipient: label(actorId(call)),
      rawPublished: true,
      readSameTurn: true,
      committedCombination: true,
      publishToReadMs: duration(peerWrite.reply, actualRead.reply),
      readToCombineMs: duration(actualRead.reply, reply),
    });
  }
  const participants = originals.size;
  return {
    status: failed.length
      ? 'FAIL'
      : reasons.length || handoffs.length < participants
        ? 'INCONCLUSIVE'
        : 'PASS',
    reasons: [
      ...new Set([
        ...failed,
        ...reasons,
        ...(handoffs.length < participants ? ['incomplete-team-combination'] : []),
      ]),
    ],
    participants,
    rawPublications,
    readCalls: reads.length,
    writeCalls: writes.length,
    combinationAttempts: attempts,
    verifiedCombinations: handoffs.length,
    missingCombinations: Math.max(0, participants - handoffs.length),
    handoffs,
    limitations: [
      'Same-turn read and exact concatenation are independently checked against trusted receipts.',
      'Missing publication or missing final remains missing, even when a subset of combinations is verified.',
      'No prompt, fragment, private author identifier or content digest is returned.',
    ],
  };
}

export function research(files) {
  const { delivery, native, calls, reasons } = load(files);
  const state = delivery?.state;
  if (!state || !calls.length)
    return { status: 'INCONCLUSIVE', reasons: [...reasons, 'missing-research-state-or-calls'], handoffs: [] };
  const names = new Map();
  for (const event of native.filter((x) => x.type === 'input')) {
    try {
      const value = JSON.parse(event.prompt);
      if (value.actor) names.set(actorId(event), value.actor);
    } catch {}
  }
  const success = calls.filter((x) => x.reply?.ok && x.reply.value?.status !== 'rejected');
  const sources = success.filter(
    (x) => x.call.name === 'research_source' && Array.isArray(x.reply.value?.paragraphs),
  );
  const submissions = success.filter((x) => x.call.name === 'research_submit');
  const audit = success
    .filter((x) => x.call.name === 'research_audit' && Array.isArray(x.reply.value?.finalReport))
    .at(-1);
  const finish = success.find(
    (x) => x.call.name === 'research_finish' && x.reply.value?.status === 'complete',
  );
  const failures = [],
    label = aliases(),
    handoffs = [];
  let observedOverlapPairs = 0,
    unknownTimePairs = 0;
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i],
        b = sources[j];
      if (![a.call.at, a.reply.at, b.call.at, b.reply.at].every(Number.isFinite)) {
        unknownTimePairs++;
        continue;
      }
      if (Math.max(a.call.at, b.call.at) < Math.min(a.reply.at, b.reply.at)) observedOverlapPairs++;
    }
  const assignments = success.filter(
    (x) => x.call.name === 'research_assign' && x.reply.value?.status === 'assigned',
  );
  for (const source of sources) {
    const name = names.get(actorId(source.call));
    const assignment = assignments.find(
      (x) =>
        x.call.arguments?.child === name &&
        x.call.arguments?.document === source.call.arguments?.source &&
        seq(x.reply) < seq(source.call),
    );
    handoffs.push({
      object: 'source-read-' + (handoffs.length + 1),
      recipient: label(actorId(source.call)),
      role: source.call.role === 'citation' ? 'citation' : assignment ? 'investigator' : 'other-or-unknown',
      assignedBeforeRequest: !!assignment,
      assignmentToNativeObservedMs: assignment ? duration(assignment.reply, source.call) : null,
      nativeObservedToReplyMs: duration(source.call, source.reply),
      requestArrivalBeforeNativeHandler: 'UNKNOWN',
    });
  }
  let versionBound = false,
    distinctAuditor = false;
  if (!audit || !finish || !state.final || !submissions.length)
    reasons.push('missing-submission-audit-or-final');
  else {
    const latest = submissions.filter((x) => seq(x.reply) < seq(audit.call)).at(-1);
    distinctAuditor = !!latest && actorId(latest.call) !== actorId(audit.call);
    if (!distinctAuditor) failures.push('audit-not-independent');
    const expectedClaims = latest?.call.arguments?.claims;
    versionBound =
      equal(audit.call.arguments?.claims, expectedClaims) &&
      equal(audit.reply.value, state.final.audit) &&
      seq(audit.reply) < seq(finish.call);
    if (!versionBound) failures.push('audit-draft-or-final-version-mismatch');
    const finalRows = rows(audit.reply.value.finalReport);
    if (
      !finalRows.every(
        (r) =>
          typeof state.final.answer === 'string' &&
          state.final.answer.includes(JSON.stringify(r.claim)) &&
          state.final.answer.includes('[' + r.status + ']'),
      )
    )
      failures.push('final-render-mismatch');
  }
  const statuses = {};
  for (const row of rows(audit?.reply.value?.finalReport)) {
    const status = ['supported', 'unverified', 'corrected'].includes(row.status) ? row.status : 'other';
    statuses[status] = (statuses[status] ?? 0) + 1;
  }
  return {
    status: failures.length ? 'FAIL' : reasons.length ? 'INCONCLUSIVE' : 'PASS',
    reasons: [...new Set([...failures, ...reasons])],
    nativeSourceReads: sources.length,
    nativeSourceOverlapPairs: observedOverlapPairs,
    unknownTimePairs,
    assignedSourceReads: handoffs.filter((x) => x.assignedBeforeRequest).length,
    submissions: submissions.length,
    successfulAudits: audit ? 1 : 0,
    auditVersionBound: versionBound,
    distinctAuditor,
    finalClaimStatuses: statuses,
    concurrentDemand: 'COVERAGE_GAP',
    serializationCause: 'INCONCLUSIVE',
    handoffs,
    limitations: [
      'Native call observations occur inside the bridge handler. Missing arrival and queue timestamps prevent attributing source serialization.',
      'Assignment-to-observation includes unseparated model and client work. It is not Host overhead.',
      'Audit version and final rendering are checked. Claim semantics retain the original recorded independent auditor result.',
      'No causal critical-path savings is estimated.',
    ],
  };
}
