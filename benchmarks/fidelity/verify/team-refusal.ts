import type { Captured } from '../process.ts';
import { canonical, isObject } from '../model.ts';
type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) && value.every(isObject) ? value : []);
const row = (value: unknown): Row => (isObject(value) ? value : {});
/** Admission retries are checked against persisted state, real native requests,
 * and run facts; a projected successful inbox alone cannot satisfy this gate. */
export function verifyTeamRefusal(
  input: Row,
  sample: Captured,
  check: (condition: unknown, key: string) => void,
) {
  const attempts = rows(sample.raw.attempts),
    first = row(attempts[0]),
    retry = row(attempts[1]);
  const before = row(first.snapshot),
    again = row(retry.snapshot),
    after = row(sample.raw.after);
  check(
    attempts.length === 2 &&
      first.outcome === 'FULL' &&
      retry.outcome === 'admitted' &&
      first.requestId !== retry.requestId &&
      first.actor === input.target &&
      retry.actor === input.target,
    'freshRetry',
  );
  for (const stored of [before, again]) {
    const pending = Array.isArray(stored.pending) ? stored.pending : [];
    check(
      stored.mailboxRows === 1 &&
        stored.consumed === 0 &&
        stored.unread === true &&
        pending.length === 1 &&
        Array.isArray(pending[0]) &&
        pending[0][0] === input.target &&
        row(pending[0][1]).status === 'unknown' &&
        rows(stored.messages).length === 1 &&
        rows(stored.messages)[0].body === input.body,
      'refused',
    );
  }
  const requests = rows(sample.raw.requests),
    decisions = rows(sample.raw.decisions);
  const observations = rows(sample.raw.observations);
  const marker = String(input.body);
  const frame = (request: Row) => JSON.stringify(request.input);
  const targetFrames = requests.filter(
    (request) =>
      frame(request).includes(marker) && frame(request).includes('"actor\\":\\"' + input.target + '\\"'),
  );
  // The sender necessarily knows its own tool arguments; only unrelated peers
  // are forbidden from observing the private message body.
  const peers = (input.members as string[]).filter((actor) => actor !== input.target);
  check(
    peers.every((actor) =>
      requests
        .filter((request) => frame(request).includes('"actor\\":\\"' + actor + '\\"'))
        .every((request) => !frame(request).includes(marker)),
    ),
    'peerPrivacy',
  );
  check(
    input.interrupt === 'before'
      ? observations.length === 0 && targetFrames.length === 0
      : observations.length === 1 &&
          observations[0].actor === input.target &&
          targetFrames.length === 1 &&
          canonical(rows(observations[0].messages)) ===
            canonical([{ from: input.lead, kind: 'message', body: input.body }]) &&
          Number(observations[0].request) > 0 &&
          frame(requests[Number(observations[0].request) - 1]).includes(marker),
    'retry',
  );
  check(
    decisions.some(
      (decision) =>
        row(decision.item).name === 'team_send' && row(row(decision.item).args).body === input.body,
    ) && rows(sample.raw.calls).some((call) => call.actor === input.lead && call.op === 'send'),
    'actualSend',
  );
  const record = sample.records?.[0] ? JSON.parse(sample.records[0]) : {};
  const facts = rows(record.facts),
    names = Array.isArray(sample.raw.names) ? sample.raw.names : [];
  const targetId = names.find((item) => Array.isArray(item) && item[1] === input.target)?.[0];
  if (input.interrupt) {
    const pending = Array.isArray(after.pending) ? after.pending : [];
    const batch = row(pending[0]?.[1]),
      turn = row(batch.activation);
    const stopped = facts.findIndex((f) => f.kind === 'run.closing');
    check(
      pending.length === 1 &&
        pending[0][0] === input.target &&
        batch.status === 'unknown' &&
        after.consumed === 0 &&
        after.unread === true &&
        batch.requestId === retry.requestId &&
        batch.through === 1 &&
        turn.id &&
        stopped > 0 &&
        facts
          .slice(0, stopped)
          .some(
            (f) => f.actorId === targetId && f.kind === 'activation.queued' && row(f.subject).id === turn.id,
          ) &&
        facts
          .slice(stopped)
          .some(
            (f) =>
              f.actorId === targetId &&
              (f.kind === 'activation.failed' || f.kind === 'activation.cancelled') &&
              row(f.subject).id === turn.id,
          ) &&
        !facts.some((f) => f.kind === 'activation.settled' && row(f.subject).id === turn.id) &&
        sample.raw.resources === 'released' &&
        sample.raw.execution === 'stopped',
      'afterRecovery',
    );
    return;
  }
  check(
    after.consumed === 1 &&
      after.unread === false &&
      Array.isArray(after.pending) &&
      after.pending.length === 0 &&
      sample.raw.resources === 'released' &&
      sample.raw.execution === 'stopped',
    'acknowledged',
  );
  check(
    facts.filter((fact) => fact.kind === 'activation.settled' && fact.actorId === targetId).length ===
      (input.program === 'live' ? 1 : 2),
    'settlementReceipt',
  );
}
