import { verifyResearchFailure } from './research.ts';
import { verifyTeamRefusal } from './team-refusal.ts';
import { verifyAgensh } from './agensh.ts';
import { verifyScaleHistory, verifyScaleRollback } from './scale-history.ts';
import type { Captured } from '../process.ts';
import { canonical, isObject, requireValue, type Vector } from '../model.ts';

type Row = Record<string, unknown>;
function list(value: unknown): Row[] {
  requireValue(Array.isArray(value) && value.every(isObject), 'Missing independent raw evidence');
  return value;
}
function asRow(value: unknown): Row {
  requireValue(isObject(value), 'Missing evidence object');
  return value;
}
const same = (a: unknown, b: unknown) => a !== undefined && b !== undefined && canonical(a) === canonical(b);
const contains = (value: unknown, text: unknown) =>
  typeof text === 'string' &&
  !!text &&
  (typeof value === 'string' ? value : JSON.stringify(value)).includes(text);
const event = (sample: Captured, key: string) => sample.events.find((e) => e.key === key)?.value;

export class UnsupportedObservation extends Error {
  readonly key: string;
  constructor(key: string) {
    super('Observation contradicts the original evidence: ' + key);
    this.key = key;
  }
}
function check(ok: unknown, key: string): asserts ok {
  if (!ok) throw new UnsupportedObservation(key);
}

function board(id: string, input: Row, sample: Captured) {
  const { raw } = sample;
  const members = list(raw.members),
    calls = list(raw.calls),
    storage = asRow(raw.storage);
  const entries = list(raw.entries),
    trace = list(raw.trace),
    requests = list(asRow(raw.provider).requests);
  const pieces = input.fragments as string[];
  const ids = members.map((m) => m.id);
  const record = JSON.parse(sample.records![0]);
  const facts = list(record.facts);
  const dispatches = facts.filter((f) => f.kind === 'activation.dispatched');
  check(
    ids.length === 4 &&
      new Set(ids).size === 4 &&
      members.every((m) => m.run === record.runId) &&
      ids.every((actor) => dispatches.filter((f) => f.actorId === actor).length === 1),
    'dispatches',
  );
  check(
    record.limits.maxSubscriptions === 0 && !facts.some((f) => String(f.kind).startsWith('subscription.')),
    'subscriptions',
  );
  const leases = list(storage.leases);
  check(
    ids.every((id) => leases.some((l) => l.agent === id && l.released === 1)),
    'shutdown',
  );
  const values = list(storage.values);
  check(same(values.find((v) => v.key === 'entries')?.value ?? [], entries), 'storedAuthors');
  const receipts = list(storage.receipts);
  for (const [i, m] of members.entries()) {
    const own = trace.filter((e) => asRow(e.agent).id === m.id);
    const first = own.filter((e) => e.type === 'input');
    check(
      first.length === 1 &&
        first[0].prompt === pieces[i] &&
        requests.some(
          (r) => contains(r.input, pieces[i]) && pieces.every((p, j) => i === j || !contains(r.input, p)),
        ),
      'privateInputs',
    );
    const commands = calls.filter((c) => c.subject === m.id);
    check(
      commands.every((c) => c.generation === m.generation),
      'causalChains',
    );
    if (id !== 'B02' && id !== 'B03') continue;
    const [original, read, use] = commands;
    check(
      original?.op === 'write' &&
        asRow(original.input).text === pieces[i] &&
        entries.some(
          (e) => e.operationId === original.operationId && e.author === m.id && e.text === pieces[i],
        ),
      'storedAuthors',
    );
    check(read?.op === 'read' && use?.op === 'write', 'readWitnesses');
    const combined = asRow(use.input).text;
    const peer = list(read.value).find(
      (e) =>
        e.author !== m.id &&
        pieces[i] + '+' + e.text === combined &&
        pieces[ids.indexOf(e.author)] === e.text,
    );
    check(
      peer &&
        calls
          .slice(0, calls.indexOf(read))
          .some(
            (c) =>
              c.op === 'write' &&
              c.operationId === peer.operationId &&
              c.subject === peer.author &&
              c.generation === peer.generation,
          ),
      'readWitnesses',
    );
    const sent = own.find((e) => e.type === 'call' && e.name === 'board_read');
    const response = own.find((e) => e.type === 'result' && e.id === sent?.id);
    const write = own.find(
      (e) => e.type === 'call' && e.name === 'board_write' && asRow(e.arguments).text === combined,
    );
    check(
      sent &&
        response &&
        write &&
        own.indexOf(response) > own.indexOf(sent) &&
        own.indexOf(response) < own.indexOf(write) &&
        same(response.value, read.value) &&
        requests.some(
          (r) =>
            contains(r.input, original.operationId) &&
            contains(r.input, peer.operationId) &&
            !contains(r.input, combined),
        ),
      'readWitnesses',
    );
    check(
      commands.every((c) =>
        receipts.some(
          (r) => r.subject === m.id && r.generation === m.generation && r.operation === c.operationId,
        ),
      ) &&
        entries.some(
          (e) =>
            e.author === m.id &&
            e.generation === m.generation &&
            e.operationId === use.operationId &&
            e.text === combined,
        ),
      'causalChains',
    );
  }
  if (input.action === 'missing_final') {
    const close = facts.findIndex((f) => f.kind === 'run.closing');
    const failed = facts.slice(0, close).filter((f) => f.kind === 'activation.failed');
    check(
      raw.memberFailure === true &&
        failed.length === 1 &&
        failed[0].actorId === ids[0] &&
        facts.indexOf(failed[0]) < close &&
        !trace.some((e) => e.type === 'final') &&
        !facts.some((f) => f.kind === 'activation.settled') &&
        trace.some(
          (e) =>
            e.type === 'input' &&
            asRow(e.agent).id === ids[0] &&
            asRow(e.activation).id === asRow(failed[0].subject).id,
        ),
      'memberFailure',
    );
    check(
      close >= 0 &&
        ids
          .slice(1)
          .every((id) =>
            facts
              .slice(close)
              .some(
                (f) =>
                  f.actorId === id && ['activation.failed', 'activation.cancelled'].includes(String(f.kind)),
              ),
          ) &&
        asRow(raw.report).outcome === 'cancelled' &&
        asRow(raw.report).resources === 'released',
      'cleanup',
    );
  }
  if (id === 'B04') {
    const exit = facts.findIndex((f) => f.kind === 'activation.settled' && f.actorId === ids[0]);
    const after = facts.slice(exit + 1);
    check(
      exit >= 0 &&
        raw.exitedAt === 0 &&
        entries.length === 3 &&
        entries.every((e) => e.author !== ids[0]) &&
        !after.some((f) => f.actorId === ids[0] && f.kind === 'activation.dispatched'),
      'quietBeforeWrite',
    );
    check(
      requests.filter((r) => contains(r.input, pieces[0])).length === raw.firstExitedCount,
      'postExitRequests',
    );
  }
}

function legionClock(sample: Captured) {
  const sent = list(sample.raw.sent);
  const initial = sent.filter((s) => asRow(s.input).reason === 'start');
  check(new Set(initial.map((s) => s.name)).size === 4, 'memberCount');
  const checkpoints = list(event(sample, 'promptsByTick'));
  for (const tick of checkpoints) {
    const sentBefore = sent.filter(
      (s) => s.name === initial[1].name && Number(s.at) <= Number(tick.at) && asRow(s.input).round !== 1,
    );
    check(
      same(
        tick.prompts,
        sentBefore.map((s) => ({
          agent: s.name,
          at: s.at,
          round: asRow(s.input).round,
          kind: asRow(s.input).phase,
          why: asRow(s.input).reason,
        })),
      ),
      'promptsByTick',
    );
  }
}

function generation(sample: Captured) {
  const native = list(sample.raw.native);
  const sessions = native.filter((e) => e.type === 'session');
  const resources = list(sample.raw.environment);
  const alive = resources.filter((r) => r.kind === 'allocated');
  const requests = list(asRow(sample.raw.requests).requests);
  const outputs = requests.flatMap((r) => list(r.input)).filter((i) => i.type === 'function_call_output');
  check(
    outputs.length === 2 &&
      outputs.every(
        (o, i) =>
          contains(o.output, '"generation":' + (i + 1)) && contains(o.output, '"freshWorkspace":true'),
      ),
    'generations',
  );
  check(
    alive.length === 2 &&
      new Set(alive.map((r) => r.resourceId)).size === 2 &&
      sessions.length === 2 &&
      new Set(sessions.map((e) => e.sessionId)).size === 2 &&
      sessions.every((e) => e.resumed === false) &&
      alive.every((r) =>
        resources.some(
          (v) => v.kind === 'released' && v.resourceId === r.resourceId && v.identity === r.identity,
        ),
      ),
    'generations',
  );
}

function ranking(input: Row, sample: Captured) {
  for (const { relevance, weights, addresses, capture } of list(input.operations) as {
    relevance: number[];
    weights: number[];
    addresses: string[];
    capture: string;
  }[]) {
    const maximum = Math.max(...relevance);
    const eligible = addresses.map((address, i) => ({ address, i })).filter((m) => relevance[m.i] > 0);
    const score = (i: number) => weights[i] + relevance[i] / maximum;
    const order = eligible
      .sort((l, r) => score(r.i) - score(l.i) || l.i - r.i)
      .slice(0, 8)
      .map((m) => m.address);
    check(same(order, event(sample, capture)), capture);
  }
}

function retrieval(vector: Vector, sample: Captured) {
  const rows = list(sample.raw.retrieval);
  const req = rows.filter((r) => r.phase === 'request'),
    responses = rows.filter((r) => r.phase === 'response');
  check(
    req.length === 2 &&
      responses.length === 2 &&
      req.every((r) => responses.some((t) => r.actor === t.actor && r.source === t.source)) &&
      new Set(req.map((r) => r.actor)).size === (vector.name === 'two_workers' ? 2 : 1) &&
      Math.max(...req.map((r) => Number(r.at))) < Math.min(...responses.map((r) => Number(r.at))),
    'parallel',
  );
}

function recipient(input: Row, sample: Captured) {
  const rows = list(sample.raw.modelRows),
    requests = list(sample.raw.requests),
    events = list(sample.raw.nativeEvents);
  check(
    rows.length > 0 &&
      !events.some((e) => e.type === 'call' && e.name === 'team_inbox') &&
      rows.every((row) => {
        const received = requests[Number(row.request) - 1]?.input;
        return (
          row.actor === input.target &&
          received &&
          contains(received, input.target) &&
          contains(received, input.body) &&
          row.boundary === (input.busy ? 'tool' : 'idle') &&
          list(row.messages).some((m) => m.body === input.body)
        );
      }),
    'modelInputs',
  );
}

/** Independent witnesses for high-risk assertions. The event comparison still
 * checks every declaration. These additional checks bind a correct-looking
 * answer to specific actor, tool, clock, historical and release evidence. */
export function witness(id: string, vector: Vector, input: Row, sample: Captured) {
  const { raw } = sample;
  if (id.startsWith('B')) return board(id, input, sample);
  if (id === 'R07') return verifyResearchFailure(input, sample, check);
  if (id === 'L04' && raw.sent) return legionClock(sample);
  if (id === 'L18' && vector.name === 'nativeWorkers') {
    const requests = list(asRow(raw.provider).requests),
      received = list(raw.received);
    const graph = String(raw.graph).trim().split('\n').slice(0, -1);
    const authors = new Set(graph.map((line) => line.split(' ').at(-2)));
    check(
      authors.size >= 2 &&
        list(raw.trace).filter((e) => e.type === 'session' && !e.resumed).length === 4 &&
        received.filter((e) => e.phase === 'final').length === 4 &&
        received.some(
          (e) =>
            String(e.reason).startsWith('wake:') &&
            requests.some((req) => contains(req.input, e.reason) && contains(req.input, e.name)),
        ),
      'nativeInteraction',
    );
    check(asRow(raw.normal).exit === 0 && asRow(raw.ablated).exit !== 0, 'nativeDelivery');
  }
  if (id === 'A03') {
    const requests = list(raw.requests);
    check(
      requests.length >= 2 &&
        contains(requests[1].input, input.marker) &&
        !contains(requests[0].input, input.marker) &&
        !contains(requests[1].input, input.group),
      'toolContent',
    );
  }
  if (id === 'A13') {
    const before = asRow(raw.original),
      after = asRow(raw.replacement);
    check(
      before.username !== after.username &&
        before.slot === after.slot &&
        Number(before.generation) + 1 === after.generation &&
        raw.released === true,
      'identities',
    );
  }
  if (id === 'A05' || id === 'A16') return verifyAgensh(id, vector, input, sample, check);
  if (id === 'G05') return generation(sample);
  if (id === 'S05' && vector.name === 'manual') return ranking(input, sample);
  if (id === 'S05' && vector.name === 'corpus') return verifyScaleHistory(input, sample, check);
  if (id === 'S04' && vector.name === 'transaction-rollback') return verifyScaleRollback(sample, check);
  if (id === 'S06') {
    const native = asRow(raw.native),
      requests = list(asRow(native.requests).requests);
    const actual = requests
      .flatMap((r) => list(r.input))
      .filter((i) => String(i.type).endsWith('tool_call_output') || i.type === 'function_call_output');
    check(
      actual.length > 0 &&
        list(native.delivered).length > 0 &&
        actual.every((o) => !/(?:^|[^a-z])(author|weight|score|bm25)["\\]/i.test(JSON.stringify(o.output))),
      'message',
    );
  }
  if (id === 'S08' && vector.name === 'history_rewrite') {
    const history = asRow(raw.history),
      decisions = list(history.decisions),
      summaries = list(history.summaries);
    const requests = list(asRow(history.requests).requests);
    const sent = (index: number, value: Row) =>
      list(requests[index].input).some(
        (item) =>
          Array.isArray(item.content) &&
          list(item.content).some(
            (part) =>
              typeof part.text === 'string' &&
              part.text.startsWith('{') &&
              same(JSON.parse(part.text), value),
          ),
      );
    check(
      requests.length === 20 &&
        decisions.length === 18 &&
        summaries.length === 2 &&
        list(history.actions).length === 17 &&
        asRow(list(history.actions)[0].reply).status === 'rejected' &&
        list(decisions[9].turns).length === 9 &&
        sent(9, decisions[9]) &&
        [0, 1].every((i) => {
          const summary = summaries[i],
            resumed = decisions[10 + 7 * i];
          return (
            list(summary.turns).length === 7 &&
            summary.previousSummary === decisions[9 + 7 * i].summary &&
            list(resumed.turns).length === 3 &&
            resumed.summary !== summary.previousSummary &&
            sent(10 + 8 * i, summary) &&
            sent(11 + 8 * i, resumed)
          );
        }) &&
        !contains(requests[11], 'history-action-1"') &&
        !contains(requests[19], 'history-action-13') &&
        asRow(history.report).resources === 'released',
      'history',
    );
  }
  if (id === 'T06' && vector.name === 'api_error') {
    const native = list(raw.nativeEvents),
      errors = raw.errors;
    const message = list(list(event(sample, 'leadInputs'))[0].messages)[0];
    const failure = native.find((row) => row.name === 'native.failure');
    check(
      failure &&
        Array.isArray(errors) &&
        errors.length === 1 &&
        native.some(
          (row) =>
            row.type === 'input' &&
            same(row.activation, failure.activation) &&
            contains(row.prompt, message.from),
        ) &&
        contains(message.body, errors[0]) &&
        list(raw.requests).some((row) => contains(row.input, errors[0])),
      'leadInputs',
    );
  }
  if (id === 'R03') return retrieval(vector, sample);
  if (id === 'T05' && input.scenario === 'activation_refusal') return verifyTeamRefusal(input, sample, check);
  if (id === 'T04') return recipient(input, sample);
  if (id === 'X03') {
    const result = raw.result ? asRow(raw.result) : raw;
    const run = asRow(result.run),
      workspace = asRow(result.workspace);
    const leases = list(run.resources),
      allocated = leases.filter((l) => l.status === 'allocated');
    check(
      allocated.length > 0 &&
        allocated.every(
          (a) =>
            leases
              .filter((e) => e.lease === a.lease && e.agent === a.agent)
              .map((e) => e.status)
              .join('/') === 'allocated/stopped/released',
        ) &&
        run.record === sample.records?.[0],
      'release',
    );
    check(
      input.environment === 'worktree'
        ? workspace.sourcePreserved === true
        : (input.environment === 'opensandbox' || workspace.networkRemoved === true) &&
            Array.isArray(workspace.absent) &&
            workspace.absent.length === allocated.length,
      'release',
    );
  }
}
