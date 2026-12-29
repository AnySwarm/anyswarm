// Offline evidence checks. Never execute an imported artifact or disclose its text.
const array = (x) => (Array.isArray(x) ? x : []);
const identity = (row) =>
  [row.agent?.run, row.agent?.id, row.agent?.generation, row.activation?.id].join('/');
const key = (row) => identity(row) + '/' + row.id;
const order = (row) => (Number.isFinite(row?.seq) ? row.seq : null);
const body = (x) => JSON.stringify(x ?? null);
const equal = (a, b) => body(a) === body(b);
const has = (x, field) => body(x).includes(field.field) && body(x).includes(field.expected);
function context(files) {
  const delivery = files['delivery.json'];
  const native = array(files['native.jsonl'] ?? delivery?.run?.events);
  const results = new Map();
  const conflicts = new Set();
  for (const row of native.filter((x) => x.type === 'result')) {
    const previous = results.get(key(row));
    if (previous && !equal(previous, row)) conflicts.add(key(row));
    else results.set(key(row), row);
  }
  const calls = native
    .filter((x) => x.type === 'call')
    .map((call) => ({ call, reply: results.get(key(call)) }));
  const issues = [];
  if (!delivery || !native.length) issues.push('missing-run-or-native-evidence');
  if (conflicts.size) issues.push('conflicting-result-identity');
  if (calls.some((x) => !x.reply)) issues.push('unmatched-native-call');
  if (native.some((x) => order(x) === null)) issues.push('missing-source-order');
  return { delivery, native, calls, issues };
}
function aliases() {
  const names = new Map();
  return (value) => {
    if (!names.has(value)) names.set(value, 'member-' + (names.size + 1));
    return names.get(value);
  };
}
function interval(a, b) {
  return Number.isFinite(a?.at) && Number.isFinite(b?.at) && b.at >= a.at ? b.at - a.at : null;
}

export function teams(files) {
  const { delivery, native, calls, issues } = context(files);
  const contract = files['contract.json'];
  const state = delivery?.state;
  const tasks = array(state?.tasks);
  const frozen = array(delivery?.run?.files);
  if (!Array.isArray(contract) || !contract.length || !tasks.length || !frozen.length)
    return {
      status: 'INCONCLUSIVE',
      reasons: [...issues, 'missing-contract-task-or-frozen-file'],
      handoffs: [],
    };
  if (
    contract.some(
      (x) => typeof x.field !== 'string' || typeof x.expected !== 'string' || !x.field || !x.expected,
    )
  )
    return { status: 'FAIL', reasons: ['invalid-contract'], handoffs: [] };
  const deliveredSource = state?.delivered?.artifact?.source;
  const completed = calls.filter(
    (x) => x.call.name === 'team_complete' && x.reply?.ok && x.reply.value?.status === 'completed',
  );
  const final = completed.find(
    (x) =>
      typeof x.call.arguments?.result?.source === 'string' &&
      x.call.arguments.result.source === deliveredSource,
  );
  const matches = frozen.filter((x) => x.content === deliveredSource);
  if (!final || matches.length !== 1)
    return {
      status: issues.length ? 'INCONCLUSIVE' : 'FAIL',
      reasons: [...issues, 'frozen-delivered-version-mismatch'],
      handoffs: [],
    };
  const reportTask = tasks.find((t) => t.id === final.call.arguments.task);
  const names = new Map();
  for (const row of native.filter((x) => x.type === 'input')) {
    try {
      const p = JSON.parse(row.prompt);
      if (typeof p.actor === 'string') names.set(row.agent.id, p.actor);
    } catch {}
  }
  const writer = names.get(final.call.agent.id);
  const failures = [];
  if (!writer || reportTask?.owner !== writer || reportTask.status !== 'completed')
    failures.push('actual-final-owner-mismatch');
  if (array(reportTask?.depends).some((id) => !tasks.some((t) => t.id === id && t.status === 'completed')))
    failures.push('unfinished-prerequisite');
  const label = aliases();
  const sends = calls.filter(
    (x) => x.call.name === 'team_send' && x.reply?.ok && x.reply.value?.status === 'sent',
  );
  const handoffs = [];
  let uniqueDirectFields = 0,
    transportedFields = 0,
    sourceAmbiguousFields = 0;
  for (const field of contract) {
    const relevant = sends.filter(
      (x) =>
        x.call.arguments?.target === writer &&
        has(x.call.arguments?.body, field) &&
        order(x.call) < order(final.call),
    );
    const receiverRows = native.filter(
      (x) =>
        x.agent?.id === final.call.agent.id &&
        order(x) < order(final.call) &&
        ((x.type === 'input' && has(x.prompt, field)) ||
          (x.type === 'result' && x.ok && has(x.value, field))),
    );
    const first = receiverRows.sort((a, b) => order(a) - order(b))[0];
    const direct = relevant.find((x) => {
      const sender = names.get(x.call.agent.id);
      if (!sender || x.call.agent.id === final.call.agent.id || !first || order(x.call) >= order(first))
        return false;
      let payload = first.type === 'result' ? first.value : null;
      if (first.type === 'input') {
        try {
          payload = JSON.parse(first.prompt);
        } catch {}
      }
      if (!payload || typeof payload !== 'object') return false;
      const { messages, ...publicContext } = payload;
      if (has(publicContext, field)) return false;
      return array(messages).some((m) => m.from === sender && has(m.body, field));
    });
    const sourcePresent = typeof deliveredSource === 'string' && has(deliveredSource, field);
    if (relevant.length && receiverRows.length) transportedFields++;
    let independentProducer = false;
    if (direct) {
      const producerName = names.get(direct.call.agent.id);
      independentProducer = calls.some(
        ({ call, reply }) =>
          call.name === 'team_brief' &&
          call.agent.id === direct.call.agent.id &&
          call.agent.generation === direct.call.agent.generation &&
          reply?.ok &&
          order(reply) < order(direct.call) &&
          has(reply.value?.material ?? [], field) &&
          tasks.some(
            (t) =>
              array(reportTask?.depends).includes(t.id) &&
              t.id === call.arguments.task &&
              t.id === reply.value.task &&
              t.owner === producerName &&
              t.owner !== writer,
          ),
      );
    }
    const unique = !!direct && independentProducer && sourcePresent;
    if (unique) uniqueDirectFields++;
    else if (receiverRows.length && sourcePresent) sourceAmbiguousFields++;
    if (!sourcePresent) failures.push('contract-field-missing-from-frozen-source');
    handoffs.push({
      object: 'field-' + (handoffs.length + 1),
      producer: direct ? label(names.get(direct.call.agent.id)) : null,
      recipient: label(writer ?? final.call.agent.id),
      transmitted: relevant.length > 0,
      observed: receiverRows.length > 0,
      usedInFrozenSource: sourcePresent,
      attribution: unique ? 'direct-first-exposure' : 'INCONCLUSIVE',
      sendToObservedMs: direct ? interval(direct.call, first) : null,
      observedToSubmittedMs: first ? interval(first, final.call) : null,
    });
  }
  const checker = array(files['tests.json']);
  const recordedChecks = checker.length
    ? {
        total: checker.length,
        passed: checker.filter((x) => x.passed === true).length,
        status: 'recorded-only',
      }
    : null;
  if (!recordedChecks) issues.push('missing-recorded-independent-checks');
  if (recordedChecks && recordedChecks.passed !== recordedChecks.total)
    failures.push('recorded-independent-check-failure');
  if (uniqueDirectFields !== contract.length) issues.push('nonunique-or-missing-direct-origin');
  return {
    status: failures.length ? 'FAIL' : issues.length ? 'INCONCLUSIVE' : 'PASS',
    reasons: [...new Set([...failures, ...issues])],
    fields: contract.length,
    frozenVersionMatches: matches.length === 1,
    actualOwnersDistinct: independentOwners(tasks, reportTask),
    uniqueDirectFields,
    transportedFields,
    sourceAmbiguousFields,
    recordedChecks,
    artifactExecution: 'NOT_RUN',
    handoffs,
    limitations: [
      'Static equality verifies the frozen submitted version. Imported source was not executed.',
      'First matching exposure is checked across recorded inputs and replies. Missing earlier context makes provenance inconclusive.',
      'Message removal checks evidential dependence only. It does not prove counterfactual model behavior.',
    ],
  };
}
function independentOwners(tasks, final) {
  const owners = array(final?.depends).map((id) => tasks.find((t) => t.id === id)?.owner);
  return !!final && owners.every((x) => x && x !== final.owner);
}

export function scale(files) {
  const { delivery, native, calls, issues } = context(files);
  const messages = array(delivery?.state?.messages),
    trace = array(delivery?.state?.trace),
    actions = delivery?.state?.actions;
  if (!messages.length || !calls.length || !actions || !trace.length)
    return {
      status: 'INCONCLUSIVE',
      reasons: [...issues, 'missing-publication-action-or-native-evidence'],
      handoffs: [],
    };
  const failures = [],
    members = new Map();
  if (new Set(messages.map((x) => x.address)).size !== messages.length) failures.push('duplicate-address');
  const publications = calls.filter(
    (x) => x.call.name === 'knowledge_publish_message' && x.reply?.ok && x.reply.value?.status === 'ok',
  );
  for (const { call, reply } of publications) {
    const message = messages.find((m) => m.address === reply.value.address);
    if (
      !message ||
      !['subtask', 'artifact', 'rationale', 'references'].every((k) => equal(message[k], call.arguments[k]))
    ) {
      failures.push('publication-state-native-mismatch');
      continue;
    }
    const previous = members.get(call.agent.id);
    if (previous && previous !== message.author) failures.push('publication-author-mismatch');
    members.set(call.agent.id, message.author);
  }
  const actorCounts = new Map();
  for (const { call } of calls) {
    const actor = members.get(call.agent.id);
    if (!actor) {
      issues.push('unlinked-member-action');
      continue;
    }
    actorCounts.set(actor, (actorCounts.get(actor) ?? 0) + 1);
  }
  if (
    Object.keys(actions).length !== actorCounts.size ||
    Object.entries(actions).some(([actor, count]) => count !== (actorCounts.get(actor) ?? 0)) ||
    trace.length !== calls.length
  )
    failures.push('consumption-mismatch');
  const visits = calls.filter(
    (x) => x.call.name === 'knowledge_visit_messages' && x.reply?.ok && x.reply.value?.status === 'ok',
  );
  const searches = calls.filter(
    (x) => x.call.name === 'knowledge_search_datastore' && x.reply?.ok && x.reply.value?.status === 'ok',
  );
  const label = aliases(),
    handoffs = [];
  for (const publication of publications) {
    const downstream = messages.find((m) => m.address === publication.reply.value.address);
    if (!downstream) continue;
    for (const address of array(downstream.references)) {
      const upstream = messages.find((m) => m.address === address);
      if (!upstream || upstream.author === downstream.author) continue;
      const created = publications.find((x) => x.reply.value.address === address);
      const visit = visits.find(
        (x) =>
          x.call.agent.id === publication.call.agent.id &&
          x.call.agent.generation === publication.call.agent.generation &&
          order(x.reply) < order(publication.call) &&
          array(x.reply.value.messages).some(
            (m) => m.address === address && ['artifact', 'references'].every((k) => equal(m[k], upstream[k])),
          ),
      );
      const search = searches.find(
        (x) =>
          x.call.agent.id === publication.call.agent.id &&
          x.call.agent.generation === publication.call.agent.generation &&
          order(x.reply) < order(visit?.call) &&
          array(x.reply.value.messages).some((m) => m.address === address),
      );
      if (
        !created ||
        !visit ||
        !array(visit.call.arguments.addresses).includes(address) ||
        order(created.reply) >= order(visit.call)
      ) {
        failures.push('peer-citation-without-prior-visit');
        continue;
      }
      handoffs.push({
        object: 'publication-' + (messages.indexOf(upstream) + 1),
        version: 1,
        producer: label(upstream.author),
        recipient: label(downstream.author),
        downstream: 'publication-' + (messages.indexOf(downstream) + 1),
        searched: !!search,
        visited: true,
        cited: true,
        substantiveAdoption: 'INCONCLUSIVE',
        publishToVisitedMs: interval(created.reply, visit.reply),
        visitedToCitedMs: interval(visit.reply, publication.call),
      });
    }
  }
  if (!handoffs.length) failures.push('no-cross-member-visit-citation-chain');
  return {
    status: failures.length ? 'FAIL' : issues.length ? 'INCONCLUSIVE' : 'PASS',
    reasons: [...new Set([...failures, ...issues])],
    publications: messages.length,
    calls: calls.length,
    searches: searches.length,
    visits: visits.length,
    consumption: Object.values(actions).every(Number.isSafeInteger)
      ? Object.values(actions).reduce((a, b) => a + b, 0)
      : null,
    visitedAndCitedPairs: handoffs.length,
    independentAdopters: new Set(handoffs.map((x) => x.recipient)).size,
    unadoptedOrUnobservedPublications: messages.filter(
      (m) => !handoffs.some((h) => h.object === 'publication-' + (messages.indexOf(m) + 1)),
    ).length,
    handoffs,
    limitations: [
      'References and prior actual visits establish structural reuse, not model comprehension.',
      'Content and addresses stay private. Consumer IDs are aliases within this result.',
      'No new model calls or imported code execution.',
    ],
  };
}
