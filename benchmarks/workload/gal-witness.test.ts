import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
const { git, agensh, legion } = await import(new URL('./gal-witness.mjs', import.meta.url).href);

const person = (id: string) => ({ run: 'run-private', id, generation: 1 });
const head = (n: number) => String(n).padStart(40, '0');
const copy = <T>(value: T): T => structuredClone(value);
function gitFixture(): Record<string, any> {
  const events: any[] = [],
    resources: any[] = [],
    clones: any[] = [];
  for (let i = 0; i < 6; i++) {
    const id = 'PRIVATE_MEMBER_' + i,
      at = i < 3 ? i * 5 + 10 : 120 + i * 10;
    events.push({
      type: 'input',
      agent: person(id),
      activation: { id: 'turn-' + i },
      at: at + 2,
      seq: i + 1,
      prompt: 'Shared task. This is generation ' + (i < 3 ? 1 : 2) + '.',
    });
    clones.push({ agent: id, at, head: head(i < 3 ? 0 : 3) });
    resources.push(
      { agent: id, status: 'allocated', at: at - 5 },
      { agent: id, status: 'stopped', at: at + 100 },
      { agent: id, status: 'released', at: at + 101 },
    );
  }
  return {
    'delivery.json': {
      run: { events, resources },
      head: head(3),
      history: [0, 1, 2].map((i) => ({
        agent: 'PRIVATE_MEMBER_' + i,
        kind: 'push',
        accepted: true,
        before: head(i),
        after: head(i + 1),
        at: 50 + i * 30,
      })),
    },
    'clones.jsonl': clones,
    ...Object.fromEntries(
      ['lexer', 'parser', 'codegen', 'compile'].map((name) => [
        'tree/' + name + '.mjs',
        Buffer.from('PRIVATE_SOURCE_' + name),
      ]),
    ),
  };
}
test('G checks independent clone/service head handoffs and preserves unknown exact seat or score', () => {
  const input = gitFixture(),
    output = git(input);
  assert.equal(output.status, 'PASS');
  assert.equal(output.clones, 6);
  assert.deepEqual(output.generationCounts, { 1: 3, 2: 3 });
  assert.equal(output.handoffs.length, 3);
  assert.equal(output.presentNonemptyModules, 4);
  assert.equal(output.exactSeatPredecessor, 'INCONCLUSIVE');
  assert.equal(output.taskCorrectness, 'INCONCLUSIVE');
  assert.equal(output.moduleExecution, 'NOT_RUN');
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_|run-private|tree\//);
  const wrongHead = copy(input);
  wrongHead['delivery.json'].head = head(9);
  assert.equal(git(wrongHead).status, 'FAIL');
  const wrongMember = copy(input);
  wrongMember['delivery.json'].run.resources[11].agent = 'foreign';
  assert.notEqual(git(wrongMember).status, 'PASS');
  const emptyModule = copy(input);
  emptyModule['tree/parser.mjs'] = Buffer.alloc(0);
  assert.equal(git(emptyModule).status, 'FAIL');
  const unavailable = copy(input);
  delete unavailable['tree/parser.mjs'];
  assert.equal(git(unavailable).status, 'INCONCLUSIVE');
  assert.equal(git({}).status, 'INCONCLUSIVE');
});

function agenshFixture(): Record<string, any> {
  const a = 'PRIVATE_MEMBER_A',
    b = 'PRIVATE_MEMBER_B',
    archive = Buffer.from('PRIVATE_ARCHIVE_BYTES');
  const events: any[] = [
    {
      kind: 'member.created',
      member: a,
      account: 'PRIVATE_ACCOUNT_A',
      slot: 'slot-a',
      generation: 1,
      at: 10,
    },
    {
      kind: 'member.created',
      member: b,
      account: 'PRIVATE_ACCOUNT_B',
      slot: 'slot-b',
      generation: 1,
      at: 20,
    },
    {
      kind: 'session.call',
      type: 'call',
      agent: person(a),
      activation: { id: 'turn-a' },
      id: 'send',
      name: 'messages_send',
      arguments: { to: 'PRIVATE_ACCOUNT_B', text: 'PRIVATE_MESSAGE' },
      at: 100,
    },
    { kind: 'message.received', direct: true, post: 'private-post', account: 'PRIVATE_ACCOUNT_B', at: 110 },
    {
      kind: 'session.result',
      type: 'result',
      agent: person(a),
      activation: { id: 'turn-a' },
      id: 'send',
      ok: true,
      value: JSON.stringify({ id: 'private-post', message: 'PRIVATE_MESSAGE' }),
      at: 120,
    },
    {
      kind: 'session.call',
      type: 'call',
      agent: person(a),
      activation: { id: 'turn-a' },
      id: 'retire',
      name: 'retire',
      arguments: { reason: 'finished' },
      at: 980,
    },
    {
      kind: 'session.result',
      type: 'result',
      agent: person(a),
      activation: { id: 'turn-a' },
      id: 'retire',
      ok: true,
      value: { status: 'admitted' },
      at: 990,
    },
    { kind: 'turn.settled', member: a, generation: 1, at: 1000 },
    { kind: 'slot.closed', slot: 'slot-a', reason: 'no-admission', at: 1010 },
  ];
  events.splice(2, 0, {
    type: 'input',
    kind: 'session.input',
    agent: person(a),
    activation: { id: 'turn-a' },
    prompt: 'PRIVATE_INITIAL',
    at: 40,
  });
  const settledIndex = events.findIndex((row) => row.kind === 'turn.settled');
  events.splice(settledIndex, 0, {
    type: 'final',
    kind: 'session.final',
    agent: person(a),
    activation: { id: 'turn-a' },
    text: 'PRIVATE_FINAL',
    at: 995,
  });
  const run = {
    startedAt: 0,
    admissionCutoff: 900,
    logicalDeadline: 1800,
    events,
    ledger: [a, b].flatMap((id) => [
      { kind: 'resource.allocated', agent: id, lease: 'lease-' + id, at: 0 },
      { kind: 'resource.stop', agent: id, lease: 'lease-' + id, at: 1700, result: 'stopped' },
      { kind: 'resource.release', agent: id, lease: 'lease-' + id, at: 1710, result: 'released' },
    ]),
    report: { unresolved: [] },
    frozen: {
      head: head(1),
      sha256: createHash('sha256').update(archive).digest('hex'),
      capturedAt: 1801,
      cutoff: 1800,
    },
  };
  return {
    'delivery.json': { run, scoring: { head: head(1) } },
    'review/binding.json': { head: head(1) },
    'run/deadline-submission.tar.gz': archive,
  };
}
test('A separates a post-cutoff retirement from system handover and direct visibility from use', () => {
  const input = agenshFixture(),
    output = agensh(input);
  assert.equal(output.status, 'PASS');
  assert.equal(output.earliestRetirementMs, 980);
  assert.equal(output.postCutoffRetirements, 1);
  assert.equal(output.retirementOpportunityAtDeclaration, 'NONE_BEFORE_CUTOFF');
  assert.equal(output.handoffs[0].declarationAfterCutoffMs, 80);
  assert.equal(output.handoffs[0].declarationToSettledMs, 20);
  assert.equal(output.handoffs[0].settledToClosedMs, 10);
  assert.equal(output.localInboxVisibilityWitnesses, 1);
  assert.equal(output.directMessageAdoption, 'INCONCLUSIVE');
  assert.equal(output.snapshotTimingCoverage, 'COVERAGE_GAP');
  assert.equal(output.releasedLeases, 2);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_|private-post|lease-|slot-a|000000000/);
  const wrongRecipient = copy(input);
  wrongRecipient['delivery.json'].run.events.find((row: any) => row.kind === 'message.received').account =
    'PRIVATE_ACCOUNT_A';
  assert.equal(agensh(wrongRecipient).status, 'FAIL');
  const wrongGeneration = copy(input);
  for (const row of wrongGeneration['delivery.json'].run.events.filter((row: any) => row.id === 'retire'))
    row.agent.generation = 2;
  assert.equal(agensh(wrongGeneration).status, 'FAIL');
  const wrongHead = copy(input);
  wrongHead['review/binding.json'].head = head(2);
  assert.equal(agensh(wrongHead).status, 'FAIL');
  const wrongArchive = copy(input);
  wrongArchive['run/deadline-submission.tar.gz'] = Buffer.from('different');
  assert.equal(agensh(wrongArchive).status, 'FAIL');
  const missingVisibility = copy(input);
  missingVisibility['delivery.json'].run.events = missingVisibility['delivery.json'].run.events.filter(
    (row: any) => row.kind !== 'message.received',
  );
  assert.equal(agensh(missingVisibility).status, 'INCONCLUSIVE');
  assert.equal(agensh({}).status, 'INCONCLUSIVE');
});

function legionFixture(): Record<string, any> {
  const actor = 'PRIVATE_ACTOR_A',
    target = 'PRIVATE_ACTOR_B';
  const prompt = JSON.stringify({ name: target, phase: 'loop', reason: 'wake:mention', messages: [1] });
  const native = [
    { type: 'input', agent: person('native-b'), activation: { id: 'turn' }, prompt },
    { type: 'final', agent: person('native-b'), activation: { id: 'turn' }, text: 'done' },
  ];
  return {
    'delivery.json': {
      members: [
        { name: actor, id: 'native-a' },
        { name: target, id: 'native-b' },
      ],
      calls: [
        {
          actor,
          at: 1000,
          op: 'post',
          input: { text: 'hello @' + target, channel: 'general' },
          value: {
            id: 1,
            sender: { external_id: actor },
            body: 'hello @' + target,
            reply_to: null,
            thread_id: null,
          },
        },
      ],
      native,
      status: { wakes_total: 1, final_done: 0 },
      head: head(1),
      history: [
        { agent: 'native-a', kind: 'push', before: head(0), after: head(1), at: 100, accepted: true },
        { agent: 'native-b', kind: 'fetch', before: head(1), after: head(1), at: 120, accepted: true },
      ],
    },
    'native.jsonl': native.map((row, i) => ({ ...copy(row), at: 3000 + i * 10 })),
  };
}
test('L checks addressed signal and native receipt, allowing only the added mirror timestamp', () => {
  const input = legionFixture(),
    output = legion(input);
  assert.equal(output.status, 'PASS');
  assert.equal(output.validEarlySignals, 1);
  assert.equal(output.acceptedEarlyWakeInputs, 1);
  assert.equal(output.fullyQualifiedWakeOpportunities, null);
  assert.equal(output.handoffs[0].signalToNativeInputMs, 2000);
  assert.equal(output.peerHeadFetches, 1);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_|native-b|000000000/);
  const wrongRecipient = copy(input);
  wrongRecipient['native.jsonl'][0].agent.id = 'native-a';
  delete wrongRecipient['delivery.json'].native;
  assert.equal(legion(wrongRecipient).status, 'FAIL');
  const wrongFrame = copy(input);
  wrongFrame['native.jsonl'][0].prompt = '{}';
  assert.equal(legion(wrongFrame).status, 'FAIL');
  const missing = copy(input);
  missing['delivery.json'].history = [];
  assert.equal(legion(missing).status, 'INCONCLUSIVE');
  assert.equal(legion({}).status, 'INCONCLUSIVE');
});
test('L refused parent/channel posts create no early-wake denominator or failure-to-wake claim', () => {
  const input = legionFixture();
  input['delivery.json'].calls = [
    {
      actor: 'PRIVATE_ACTOR_A',
      at: 1000,
      op: 'post',
      input: { text: 'hello', channel: 'general', reply_to: 0 },
      value: { ok: false, error: 'missing_parent' },
    },
    {
      actor: 'PRIVATE_ACTOR_B',
      at: 1200,
      op: 'post',
      input: { text: 'hello', channel: 'other' },
      value: { ok: false, error: 'unknown_channel' },
    },
  ] as any;
  input['delivery.json'].native = [];
  input['native.jsonl'] = [];
  input['delivery.json'].status.wakes_total = 0;
  const output = legion(input);
  assert.equal(output.status, 'INCONCLUSIVE');
  assert.equal(output.validEarlySignals, 0);
  assert.equal(output.fullyQualifiedWakeOpportunities, 0);
  assert.equal(output.wakeFraction, null);
  assert.deepEqual(output.refusalReasons, { missing_parent: 1, unknown_channel: 1 });
});

test('A inbox snapshots can repeat a post and cannot prove client adoption', () => {
  const input = agenshFixture();
  const trace = input['delivery.json'].run.events;
  const row = trace.find((e: any) => e.kind === 'member.created' && e.account === 'PRIVATE_ACCOUNT_B');
  const message = { event: { id: 'private-post', kind: 'dm', text: 'PRIVATE_MESSAGE' } };
  for (let n = 1; n < 3; n++) {
    const scope = { agent: person(row.member), activation: { id: 'turn-b' }, id: 'inbox-' + n };
    trace.push({ ...scope, type: 'call', name: 'messages_inbox', at: 200 + n });
    trace.push({ ...scope, type: 'result', ok: true, value: [message], at: 200 + n });
  }
  const result = agensh(input);
  assert.deepEqual(result.inboxSnapshots.sizes, [1, 1]);
  assert.equal(result.inboxSnapshots.repeatedRecipientRows, 1);
  assert.equal(result.inboxSnapshots.confirmedDirectIds, 1);
  assert.equal(result.directMessageAdoption, 'INCONCLUSIVE');
  assert.doesNotMatch(JSON.stringify(result), /private-post|PRIVATE_MESSAGE/);
});
