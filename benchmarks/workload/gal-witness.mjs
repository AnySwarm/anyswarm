import { pairFrames as paired, turnKey as context } from './pair.mjs';
// Pure checks over caller-selected historical files. No I/O or imported artifact execution.
import { createHash } from 'node:crypto';
const rows = (value) => (Array.isArray(value) ? value : []);
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const number = (value) => typeof value === 'number' && Number.isFinite(value);
const json = (value) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const interval = (start, end) => (number(start) && number(end) && end >= start ? end - start : null);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const bytes = (value) => typeof value === 'string' || value instanceof Uint8Array;
const minimum = (values) => {
  const valid = values.filter(number);
  return valid.length ? Math.min(...valid) : null;
};
function aliases() {
  const map = new Map();
  return (id) => {
    if (!map.has(id)) map.set(id, 'member-' + (map.size + 1));
    return map.get(id);
  };
}
function result(failures, gaps, data) {
  return {
    status: failures.length ? 'FAIL' : gaps.length ? 'INCONCLUSIVE' : 'PASS',
    reasons: [...new Set([...failures, ...gaps])],
    ...data,
  };
}
function history(delivery) {
  const events = rows(delivery?.history),
    failures = [],
    gaps = [];
  if (!events.length) gaps.push('missing-git-server-history');
  const writes = events.filter((row) => row.kind === 'push' && row.accepted === true);
  let previous;
  for (const write of writes) {
    if (!number(write.at) || typeof write.before !== 'string' || typeof write.after !== 'string')
      gaps.push('missing-git-transition-boundary');
    if (previous && number(previous.at) && number(write.at) && write.at < previous.at)
      failures.push('git-history-time-regression');
    if (previous && previous.after !== write.before) gaps.push('unobserved-git-head-transition');
    previous = write;
  }
  if (writes.length && typeof delivery.head === 'string' && previous.after !== delivery.head)
    failures.push('final-head-does-not-match-last-accepted-push');
  if (!delivery?.head) gaps.push('missing-final-head');
  const rejected = events.filter((row) => row.accepted === false);
  const rejectionCounts = {};
  const known = new Set(['PROTECTED_PATH', 'REMOTE_REJECTED', 'STALE_BASE', 'SEALED', 'AUTH', 'CLOSED']);
  for (const row of rejected) {
    const reason = known.has(row.reason) ? row.reason : 'OTHER';
    rejectionCounts[reason] = (rejectionCounts[reason] ?? 0) + 1;
  }
  return { events, writes, rejected, rejectionCounts, failures, gaps };
}
const modules = ['parser.mjs', 'lexer.mjs', 'codegen.mjs', 'compile.mjs'];
export function git(files) {
  const delivery = files['delivery.json'],
    run = delivery?.run;
  const failures = [],
    gaps = [],
    label = aliases();
  if (!run) return result([], ['missing-git-run'], { handoffs: [] });
  const trace = rows(files['native.jsonl'] ?? run.events);
  if (files['native.jsonl'] && run.events && canonical(files['native.jsonl']) !== canonical(run.events))
    failures.push('conflicting-native-mirrors');
  const clones = rows(files['clones.jsonl']),
    resources = rows(run.resources);
  const inputs = trace.filter((row) => row.type === 'input');
  const service = history(delivery);
  failures.push(...service.failures);
  gaps.push(...service.gaps);
  if (!clones.length || !resources.length || !inputs.length) gaps.push('missing-clone-lifecycle-or-input');
  const missingModules = modules.filter((name) => files['tree/' + name] === undefined);
  const emptyModules = modules.filter(
    (name) =>
      files['tree/' + name] !== undefined &&
      (!bytes(files['tree/' + name]) || Buffer.byteLength(files['tree/' + name]) === 0),
  );
  if (missingModules.length) gaps.push('missing-frozen-module-bytes');
  if (emptyModules.length) failures.push('empty-required-module');
  const generations = new Map();
  for (const row of inputs) {
    const match = typeof row.prompt === 'string' && /This is generation ([1-9]\d*)\./.exec(row.prompt);
    if (!match || !row.agent?.id) {
      gaps.push('missing-generation-in-native-input');
      continue;
    }
    const id = row.agent.id;
    if (generations.has(id)) failures.push('member-identity-reused-between-generations');
    generations.set(id, Number(match[1]));
  }
  if (new Set(clones.map((row) => row.agent)).size !== clones.length)
    failures.push('duplicate-clone-identity');
  const handoffs = [];
  for (const clone of clones) {
    const own = resources.filter((row) => row.agent === clone.agent);
    const allocated = own.find((row) => row.status === 'allocated');
    const stopped = own.find((row) => row.status === 'stopped');
    const released = own.find((row) => row.status === 'released');
    const input = inputs.find((row) => row.agent?.id === clone.agent);
    if (!allocated || !stopped || !released || !input) {
      gaps.push('incomplete-member-lifecycle');
      continue;
    }
    if (
      [
        interval(allocated.at, clone.at),
        interval(clone.at, input.at),
        interval(stopped.at, released.at),
      ].some((value) => value === null)
    )
      failures.push('invalid-clone-lifecycle-order');
    const seen = service.writes
      .filter(
        (row) =>
          row.after === clone.head &&
          row.agent !== clone.agent &&
          number(row.at) &&
          number(clone.at) &&
          row.at <= clone.at,
      )
      .at(-1);
    if ((generations.get(clone.agent) ?? 1) > 1) {
      if (!seen) {
        gaps.push('successor-clone-without-earlier-peer-head');
        continue;
      }
      handoffs.push({
        object: 'checkpoint-' + (handoffs.length + 1),
        producer: label(seen.agent),
        recipient: label(clone.agent),
        generation: generations.get(clone.agent),
        peerHeadAtClone: true,
        publishedToCloneMs: interval(seen.at, clone.at),
        cloneToNativeInputMs: interval(clone.at, input.at),
        exactSeatPredecessor: 'INCONCLUSIVE',
        finalArtifactAdoption: 'INCONCLUSIVE',
      });
    }
  }
  const expected = [...generations.values()].filter((generation) => generation > 1).length;
  if (expected && handoffs.length !== expected) gaps.push('incomplete-shared-checkpoint-handoffs');
  const observed = new Map();
  for (const generation of generations.values())
    observed.set(generation, (observed.get(generation) ?? 0) + 1);
  return result(failures, gaps, {
    scope: 'git-service-clone-and-static-module-witness',
    observedMembers: generations.size,
    generationCounts: Object.fromEntries([...observed].sort((a, b) => a[0] - b[0])),
    clones: clones.length,
    acceptedPushes: service.writes.length,
    rejectedGitActions: service.rejected.length,
    rejectionCounts: service.rejectionCounts,
    requiredModules: modules.length,
    presentNonemptyModules: modules.length - missingModules.length - emptyModules.length,
    moduleExecution: 'NOT_RUN',
    taskCorrectness: 'INCONCLUSIVE',
    sameLockContention: 'INCONCLUSIVE',
    exactSeatPredecessor: 'INCONCLUSIVE',
    handoffs,
    limitations: [
      'Server head equality proves checkpoint visibility at clone, not semantic adoption of a module.',
      'The supplied native prompt records the wave number, not an explicit predecessor-to-seat mapping.',
      'Frozen module bytes are checked for availability only. Imported source is never run.',
      'No final score or absence of residual locks is inferred from cached checker summaries.',
    ],
  });
}

export function agensh(files) {
  const delivery = files['delivery.json'] ?? files['deployment-result.json'];
  const run = delivery?.run ?? files['run/live-result.json'];
  if (!run) return result([], ['missing-agensh-run'], { handoffs: [] });
  const events = rows(run.events),
    { calls, failures, gaps } = paired(events);
  if (!events.length) gaps.push('missing-agensh-events');
  if (files['run/live-result.json'] && canonical(files['run/live-result.json']) !== canonical(run))
    failures.push('conflicting-agensh-run-mirror');
  const start = run.startedAt,
    cutoff = run.admissionCutoff;
  if (![start, cutoff, run.logicalDeadline].every(number) || cutoff < start || cutoff > run.logicalDeadline)
    gaps.push('missing-or-invalid-policy-clock-boundaries');
  const created = events.filter((row) => row.kind === 'member.created');
  const accounts = new Map(created.map((row) => [row.member, row.account]));
  const memberByAccount = new Map(created.map((row) => [row.account, row.member]));
  const label = aliases();
  const retirementHandoffs = [];
  const retirementCalls = calls.filter(
    (row) => row.call.name === 'retire' && row.reply?.ok && json(row.reply.value)?.status === 'admitted',
  );
  for (const { call, reply } of retirementCalls) {
    const member = created.find(
      (row) => row.member === call.agent?.id && row.generation === call.agent?.generation,
    );
    if (!member) {
      failures.push('retirement-member-generation-mismatch');
      continue;
    }
    const input = events.find((row) => row.type === 'input' && context(row) === context(call));
    const finalIndex = events.findIndex(
      (row, index) => index > events.indexOf(reply) && row.type === 'final' && context(row) === context(call),
    );
    const settledIndex =
      finalIndex < 0
        ? -1
        : events.findIndex(
            (row, index) =>
              index > finalIndex &&
              row.kind === 'turn.settled' &&
              row.member === member.member &&
              row.generation === member.generation,
          );
    const interveningInput = events.some(
      (row, index) =>
        index > finalIndex && index < settledIndex && row.type === 'input' && row.agent?.id === member.member,
    );
    const settled = input && settledIndex >= 0 && !interveningInput ? events[settledIndex] : null;
    const closed =
      settled &&
      events.find((row) => row.kind === 'slot.closed' && row.slot === member.slot && row.at >= settled.at);
    if (!settled || !closed) gaps.push('retirement-without-exact-native-final-and-slot-closure');
    retirementHandoffs.push({
      object: 'retirement-' + (retirementHandoffs.length + 1),
      producer: label(member.member),
      generation: member.generation,
      declaredAtMs: interval(start, call.at),
      admissionWindowAlreadyClosed: number(cutoff) && number(call.at) ? call.at >= cutoff : null,
      declarationAfterCutoffMs: number(call.at) && number(cutoff) ? call.at - cutoff : null,
      declarationToSettledMs: settled ? interval(call.at, settled.at) : null,
      settledToClosedMs: closed ? interval(settled.at, closed.at) : null,
      successorObserved: created.some(
        (row) => row.slot === member.slot && row.generation > member.generation,
      ),
      timingAttribution: 'same-policy-clock-observation',
      taskCriticalPath: 'INCONCLUSIVE',
    });
  }
  const direct = events.filter((row) => row.kind === 'message.received' && row.direct === true);
  const sendCalls = calls.filter((row) => row.call.name === 'messages_send');
  const sends = sendCalls.filter((row) => row.reply?.ok);
  // An inbox listing is a repeated view. It is not the broker's push
  // batch or a consumer acknowledgement. Count each (recipient, post) once.
  const listings = calls.filter(
    (x) => x.call.name === 'messages_inbox' && x.reply?.ok && Array.isArray(x.reply.value),
  );
  const sizes = listings.map((x) => x.reply.value.length);
  const inboxKeys = new Set();
  let listed = 0;
  for (const { call, reply } of listings) {
    if (!created.some((c) => c.member === call.agent.id && c.generation === call.agent.generation)) continue;
    for (const item of reply.value) {
      if (typeof item.event?.id !== 'string') continue;
      listed++;
      inboxKeys.add(JSON.stringify([call.agent.id, item.event.id]));
    }
  }
  const messageHandoffs = [];
  const confirmedIds = new Set();
  for (const { call, reply } of sends) {
    const value = json(reply.value);
    if (!value || typeof value.id !== 'string') {
      gaps.push('missing-message-service-id');
      continue;
    }
    const recipient = memberByAccount.get(call.arguments?.to);
    if (!accounts.has(call.agent?.id) || !recipient) {
      gaps.push('unlinked-direct-message-identity');
      continue;
    }
    if (direct.some((row) => row.post === value.id && row.account !== call.arguments.to))
      failures.push('direct-message-recipient-mismatch');
    const visible = direct.find(
      (row) => row.post === value.id && row.account === call.arguments.to && row.at >= call.at,
    );
    if (!visible) gaps.push('direct-message-visibility-unobserved');
    const inboxId = JSON.stringify([recipient, value.id]);
    if (confirmedIds.has(inboxId)) failures.push('duplicate-message-service-identity');
    confirmedIds.add(inboxId);
    messageHandoffs.push({
      object: 'message-' + (messageHandoffs.length + 1),
      producer: label(call.agent.id),
      recipient: label(recipient),
      localInboxVisible: !!visible,
      alsoInInboxResult: inboxKeys.has(inboxId),
      sendToLocalVisibilityMs: visible ? interval(call.at, visible.at) : null,
      clientPresentation: 'INCONCLUSIVE',
      adoption: 'INCONCLUSIVE',
    });
  }
  const frozen = object(run.frozen),
    scoring = object(delivery?.scoring),
    binding = object(files['review/binding.json']);
  if (!frozen.head || !scoring.head || !binding.head) gaps.push('missing-snapshot-head-binding');
  else if (frozen.head !== scoring.head || frozen.head !== binding.head)
    failures.push('frozen-head-mismatch');
  const archive = files['run/deadline-submission.tar.gz'];
  let archiveDigestMatches = null;
  if (!(archive instanceof Uint8Array)) gaps.push('missing-frozen-archive-bytes');
  else {
    archiveDigestMatches = typeof frozen.sha256 === 'string' && sha(archive) === frozen.sha256;
    if (!archiveDigestMatches) failures.push('frozen-archive-digest-mismatch');
  }
  const ledger = rows(run.ledger),
    allocations = ledger.filter((row) => row.kind === 'resource.allocated');
  let releasedLeases = 0;
  if (!allocations.length) gaps.push('missing-resource-ledger');
  for (const row of allocations) {
    const stop = ledger.find(
      (x) =>
        x.kind === 'resource.stop' &&
        x.agent === row.agent &&
        x.lease === row.lease &&
        x.result === 'stopped',
    );
    const release = ledger.find(
      (x) =>
        x.kind === 'resource.release' &&
        x.agent === row.agent &&
        x.lease === row.lease &&
        x.result === 'released',
    );
    if (stop && release && interval(row.at, stop.at) !== null && interval(stop.at, release.at) !== null)
      releasedLeases++;
    else gaps.push('unconfirmed-resource-lifecycle');
  }
  const after = retirementHandoffs.filter((row) => row.admissionWindowAlreadyClosed === true);
  return result(failures, gaps, {
    scope: 'retirement-local-message-and-frozen-snapshot-witness',
    membersObserved: created.length,
    retirementDeclarations: retirementHandoffs.length,
    admissionCutoffMs: interval(start, cutoff),
    postCutoffRetirements: after.length,
    earliestRetirementMs: minimum(retirementHandoffs.map((row) => row.declaredAtMs)),
    successorGenerationsObserved: created.filter((row) => row.generation > 1).length,
    retirementOpportunityAtDeclaration: retirementHandoffs.length
      ? after.length === retirementHandoffs.length
        ? 'NONE_BEFORE_CUTOFF'
        : 'REQUIRES_ADMISSION_EVIDENCE'
      : 'INCONCLUSIVE',
    directSendsObserved: sendCalls.length,
    directReceiptRows: direct.length,
    inboxSnapshots: {
      sizes,
      listed,
      uniqueRecipientRows: inboxKeys.size,
      repeatedRecipientRows: listed - inboxKeys.size,
      confirmedDirectIds: [...confirmedIds].filter((k) => inboxKeys.has(k)).length,
      noticeBatchOver32: null,
      noticeAcknowledgements: null,
    },
    confirmedDirectSends: sends.length,
    unknownDirectSends: sendCalls.filter((row) => row.reply?.code === 'UNKNOWN').length,
    localInboxVisibilityWitnesses: messageHandoffs.filter((row) => row.localInboxVisible).length,
    directMessageAdoption: 'INCONCLUSIVE',
    archiveDigestMatches,
    frozenArchiveBytes: archive instanceof Uint8Array ? archive.byteLength : null,
    snapshotPhaseTiming: {
      captureStartedMs: interval(start, frozen.captureStartedAt),
      shaResponseMs: interval(start, frozen.shaRespondedAt),
      archiveReadyMs: interval(start, frozen.archiveReadyAt),
      legacyArchiveReadyMs: interval(start, frozen.capturedAt),
    },
    snapshotTimingCoverage: ['captureStartedAt', 'shaRespondedAt', 'archiveReadyAt'].every((key) =>
      number(frozen[key]),
    )
      ? 'OBSERVED'
      : 'COVERAGE_GAP',
    allocatedLeases: allocations.length,
    releasedLeases,
    unresolvedOperations: Array.isArray(run.report?.unresolved) ? run.report.unresolved.length : null,
    taskCorrectness: 'INCONCLUSIVE',
    handoffs: [...retirementHandoffs, ...messageHandoffs],
    limitations: [
      'Retirement and slot closure use the same policy clock. Their interval is not pure system handover time.',
      'A post-cutoff retirement is not an eligible replacement opportunity. No missing successor latency is invented.',
      'Websocket visibility is distinct from actual client presentation or adoption. Tool observers precede notice decoration.',
      'The frozen archive digest binds supplied bytes, not the independent task score. The archive is never executed.',
    ],
  });
}

export function legion(files) {
  const delivery = files['delivery.json'];
  if (!delivery) return result([], ['missing-legion-run'], { handoffs: [] });
  const failures = [],
    gaps = [],
    label = aliases();
  const calls = rows(files['operations.jsonl'] ?? delivery.calls);
  if (
    files['operations.jsonl'] &&
    delivery.calls &&
    canonical(files['operations.jsonl']) !== canonical(delivery.calls)
  )
    failures.push('conflicting-operation-mirrors');
  const native = rows(files['native.jsonl'] ?? delivery.native);
  if (files['native.jsonl'] && delivery.native) {
    // Legion retained the Session frame in delivery.native, then added only the
    // relative observation time while writing native.jsonl.
    const original = rows(delivery.native);
    const comparable = native.map((row, index) => {
      const copy = { ...row };
      if (original[index] && !Object.hasOwn(original[index], 'at')) delete copy.at;
      return copy;
    });
    if (canonical(comparable) !== canonical(original)) failures.push('conflicting-native-mirrors');
  }
  if (!calls.length || !native.length) gaps.push('missing-legion-native-or-operations');
  const members = rows(delivery.members),
    memberNames = new Set(members.map((row) => row.name));
  const memberIds = new Map(members.map((row) => [row.id, row.name]));
  if (!members.length) gaps.push('missing-member-roster');
  const service = history(delivery);
  failures.push(...service.failures);
  gaps.push(...service.gaps);
  const posts = calls.filter((row) => row.op === 'post'),
    published = [],
    reasons = {};
  const known = new Set([
    'missing_parent',
    'unknown_channel',
    'empty',
    'max_len',
    'max_posts',
    'min_post_gap',
  ]);
  for (const row of posts) {
    if (row.value?.ok === false) {
      const reason = known.has(row.value.error) ? row.value.error : 'OTHER';
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      continue;
    }
    const post = row.value;
    if (!number(post?.id) || post.sender?.external_id !== row.actor || post.body !== row.input?.text) {
      failures.push('post-writer-or-content-mismatch');
      continue;
    }
    if (!memberNames.has(row.actor) || (row.input?.channel ?? 'general') !== 'general')
      failures.push('post-member-or-channel-mismatch');
    const parent =
      row.input?.reply_to == null ? null : published.find((x) => x.value.id === row.input.reply_to);
    if (row.input?.reply_to != null && !parent) failures.push('accepted-post-without-parent');
    if ((post.thread_id ?? null) !== (parent ? (parent.value.thread_id ?? parent.value.id) : null))
      failures.push('post-thread-identity-mismatch');
    published.push(row);
  }
  let validEarlySignals = 0;
  const routes = [];
  for (const row of published) {
    const post = row.value,
      thread = post.thread_id ?? post.id;
    const mentions = new Set(
      [...String(row.input.text).matchAll(/(?:^|[^\w@])@([a-zA-Z0-9_-]+)/g)].map((x) => x[1]),
    );
    const participants = new Set(
      published
        .filter((x) => x.value.id < post.id && (x.value.thread_id ?? x.value.id) === thread)
        .map((x) => x.actor),
    );
    for (const recipient of memberNames) {
      if (recipient === row.actor) continue;
      const reason = mentions.has(recipient) ? 'mention' : participants.has(recipient) ? 'thread' : 'channel';
      if (reason !== 'channel') {
        validEarlySignals++;
        routes.push({ row, recipient, reason });
      }
    }
  }
  const inputs = native
    .filter((row) => row.type === 'input')
    .map((row) => ({ row, input: json(row.prompt) }));
  const finals = native.filter((row) => row.type === 'final');
  const handoffs = [];
  const early = inputs.filter(
    (row) => typeof row.input?.reason === 'string' && row.input.reason.startsWith('wake:'),
  );
  for (const { row, input } of early) {
    const name = memberIds.get(row.agent?.id);
    const matches = routes.filter(
      (route) => route.recipient === name && rows(input.messages).includes(route.row.value.id),
    );
    if (!matches.length) {
      failures.push('early-input-without-addressed-signal');
      continue;
    }
    for (const route of matches)
      handoffs.push({
        object: 'wake-' + (handoffs.length + 1),
        producer: label(route.row.actor),
        recipient: label(name),
        signal: route.reason,
        nativeInputObserved: true,
        signalToNativeInputMs: interval(route.row.at, row.at),
        artifactAdoption: 'INCONCLUSIVE',
      });
  }
  const finalInputs = inputs.filter((row) => row.input?.phase === 'final');
  const finalDone = finalInputs.filter(({ row }) =>
    finals.some((last) => context(last) === context(row)),
  ).length;
  if (number(delivery.status?.wakes_total) && delivery.status.wakes_total !== early.length)
    failures.push('reported-wake-count-does-not-match-native-input');
  if (number(delivery.status?.final_done) && delivery.status.final_done !== finalDone)
    failures.push('reported-final-count-does-not-match-native-terminal');
  const peerReads = service.events.filter(
    (row) =>
      row.kind === 'fetch' &&
      row.accepted === true &&
      service.writes.some(
        (write) => write.agent !== row.agent && write.after === row.after && write.at <= row.at,
      ),
  );
  return result(failures, gaps, {
    scope: 'board-refusal-native-wake-and-git-head-witness',
    membersObserved: members.length,
    postAttempts: posts.length,
    acceptedPosts: published.length,
    rejectedPosts: posts.filter((row) => row.value?.ok === false).length,
    refusalReasons: reasons,
    validEarlySignals,
    fullyQualifiedWakeOpportunities: validEarlySignals === 0 ? 0 : null,
    acceptedEarlyWakeInputs: early.length,
    wakeFraction: validEarlySignals === 0 ? null : 'INCONCLUSIVE',
    finalInputsObserved: finalInputs.length,
    finalNativeTerminalsObserved: finalDone,
    membersWithoutFinalInput: Math.max(
      0,
      members.length - new Set(finalInputs.map((row) => row.row.agent?.id)).size,
    ),
    gitAcceptedPushes: service.writes.length,
    gitRejectedActions: service.rejected.length,
    peerHeadFetches: peerReads.length,
    gitFinalHeadMatches: service.writes.length ? service.writes.at(-1).after === delivery.head : null,
    handoffs,
    taskCorrectness: 'INCONCLUSIVE',
    limitations: [
      'Refused posts cannot create wake opportunities. No valid signal gives an NA wake ratio.',
      'A valid mention or thread signal alone does not prove idle, debounce or budget eligibility.',
      'Native inputs establish addressed wake receipt. Model adoption and task score require separate evidence.',
      'Operation/native times are relative monotonic time. Git server wall time is not subtracted from them.',
      'A fetch at a peer checkpoint proves visibility, not use of every change in that commit.',
    ],
  });
}
