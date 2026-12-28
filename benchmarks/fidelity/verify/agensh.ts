import type { Captured } from '../process.ts';
import type { Vector } from '../model.ts';
import { rows, optionalRow as object, type Row } from './rows.ts';
const contains = (value: unknown, text: unknown) =>
  typeof text === 'string' && !!text && JSON.stringify(value).includes(text);
const recipientInput = (request: Row) => {
  const values =
    typeof request.input === 'string'
      ? [request.input]
      : rows(request.input)
          .filter((row) => row.role === 'user')
          .flatMap((row) =>
            typeof row.content === 'string' ? [row.content] : rows(row.content).map((item) => item.text),
          );
  return { prompt: values.filter((v) => typeof v === 'string').at(-1) };
};
const historyIn = (requests: Row[]) =>
  requests.flatMap((request) => {
    const found = JSON.stringify(request.input).match(/HISTORY_([A-Za-z0-9+/=]+)/);
    if (!found) return [];
    try {
      return [JSON.parse(Buffer.from(found[1], 'base64').toString('utf8')) as Row[]];
    } catch {
      return [];
    }
  });
/** This verifier reads sealed client inputs and lifecycle receipts. It imports
 * neither the Agensh Program nor the deployment responder. */
export function verifyAgensh(
  id: string,
  vector: Vector,
  input: Row,
  sample: Captured,
  check: (ok: unknown, key: string) => void,
) {
  const raw = sample.raw;
  if (id === 'A05') {
    const count = Number(input.count),
      runs = rows(raw.runs),
      good = runs.find((r) => r.missing === false),
      bad = runs.find((r) => r.missing === true);
    const requests = rows(good?.inputs),
      first = JSON.stringify(requests[0]?.input),
      expected = Array.from({ length: count }, (_, i) => String(i + 1));
    const actual = historyIn(requests).at(-1) ?? [];
    check(raw.composed === true, 'history');
    {
      const recipient = recipientInput(requests[0] ?? {});
      const text = String(recipient.prompt ?? '');
      const messages = rows(raw.messages);
      const expectedMessages = messages.slice(count === 32 ? 0 : 1).map((row) => String(row.text));
      check(
        messages.length === count &&
          messages.map((m) => m.id).join(',') === expected.join(',') &&
          text.split('\n').slice(0, 32).join('\n') === expectedMessages.join('\n') &&
          (count === 33
            ? /Full group history: \.agensh-group-history\/group-messages-[a-f0-9]+\.jsonl; earlier mentions: [0-9]+/.test(
                text,
              )
            : !text.includes('Full group history:')) &&
          (count === 32 || !text.includes(String(messages[0]?.text))),
        'inline',
      );
      for (const [index, run] of runs.entries()) {
        const frames = rows(run.frames),
          revoked = run.revoked as unknown[],
          states = rows(run.inbox),
          native = rows(run.native);
        const ownInputs = rows(run.inputs);
        const facts = rows(JSON.parse(sample.records![index]).facts);
        check(
          frames.length === 3 &&
            Array.isArray(revoked) &&
            frames.every((f) => revoked.includes(f.activation)) &&
            new Set(revoked).size === 3 &&
            frames[0].staged === false &&
            frames[1].staged === (count === 33) &&
            frames[2].staged === false &&
            frames.every(
              (f) =>
                native.some(
                  (e) =>
                    e.type === 'input' &&
                    object(e.activation).id === f.activation &&
                    object(e.agent).id === f.agent,
                ) &&
                native.some((e) => e.type === 'final' && object(e.activation).id === f.activation) &&
                facts.some(
                  (e) =>
                    e.kind === 'activation.settled' &&
                    object(e.subject).id === f.activation &&
                    e.actorId === f.agent &&
                    object(e.data).dispatch === 'accepted',
                ),
            ) &&
            native.some(
              (e) =>
                e.type === 'input' &&
                object(e.activation).id === frames[2].activation &&
                String(e.prompt).includes('ORDINARY_AFTER_HISTORY'),
            ) &&
            ownInputs.length === (count === 33 ? 3 : 2) &&
            contains(ownInputs[1].input, run.noticeText) &&
            native.some(
              (e) =>
                e.type === 'call' &&
                e.name === 'board_snapshot' &&
                object(e.activation).id === frames[1].activation &&
                native.some(
                  (em) =>
                    em.type === 'event' &&
                    em.name === 'agensh.reply.emitted' &&
                    object(em.activation).id === frames[1].activation &&
                    object(em.data).call === e.id,
                ),
            ) &&
            states.length === count + 1 &&
            states.every((s) => s.state === 'sent' && s.attempts === 1) &&
            run.notice === 'shown',
          'history',
        );
      }
      if (count === 33) {
        const failure = object(raw.startupFailure),
          states = rows(failure.inbox),
          attempts = rows(failure.requests),
          revoked = failure.revoked,
          attempt = object(failure.failedAttempt),
          native = rows(failure.native).filter((e) => object(e.activation).id === attempt.activation),
          facts = rows(JSON.parse(sample.records![runs.length]).facts).filter(
            (e) => object(e.subject).id === attempt.activation && e.actorId === attempt.agent,
          );
        check(
          states.length === 33 &&
            states.every((e) => e.state === 'admitted') &&
            attempts.length === 1 &&
            Array.isArray(revoked) &&
            revoked.length === 2 &&
            new Set(revoked).size === 2 &&
            revoked.includes(attempt.activation) &&
            object(failure.report).resources === 'released' &&
            native.some((e) => e.type === 'input' && object(e.agent).id === attempt.agent) &&
            !native.some((e) => ['call', 'session', 'final'].includes(String(e.type))) &&
            facts.some((e) => e.kind === 'activation.accepted') &&
            facts.some((e) => e.kind === 'activation.failed' || e.kind === 'activation.cancelled') &&
            !facts.some((e) => e.kind === 'activation.settled'),
          'history',
        );
      }
    }
    check(
      good &&
        rows(good.native).some((e) => e.type === 'session') &&
        object(good.report).resources === 'released' &&
        object(good.proof).networkRemoved === true,
      'history',
    );
    if (count === 32) {
      check(contains(first, raw.marker) && actual.length === 0 && runs.length === 1, 'inline');
      return;
    }
    check(
      !contains(first, raw.marker) &&
        actual.map((row) => row.id).join(',') === expected.join(',') &&
        contains(actual[0], raw.marker),
      'history',
    );
    check(
      bad &&
        historyIn(rows(bad.inputs)).length === 0 &&
        !contains(rows(bad.inputs), raw.marker) &&
        object(bad.proof).networkRemoved === true &&
        raw.deniedHistory === true,
      'history',
    );
  }
  if (id === 'A16') {
    const trace = rows(raw.publicRows),
      created = trace.filter((t) => t.kind === 'member.created'),
      replacement = trace.find((t) => t.kind === 'member.replaced'),
      closed = trace.find((t) => t.kind === 'slot.closed');
    const old = created.find((t) => t.slot === 'team-worker1' && t.generation === 1),
      next = created.find((t) => t.slot === 'team-worker1' && t.generation === 2);
    const ledger = rows(raw.ledger),
      stop = ledger.find(
        (t) => t.kind === 'resource.stop' && t.agent === old?.member && t.result === 'stopped',
      ),
      release = ledger.find(
        (t) => t.kind === 'resource.release' && t.agent === old?.member && t.result === 'released',
      );
    const requests = rows(raw.requests),
      all = rows(raw.allRequests),
      clock = object(raw.clock);
    const marker = JSON.stringify(all.filter((r) => r.account === 'team-worker1')).match(
      /PRIVATE_ONLY_([a-f0-9]{32})/,
    )?.[1];
    check(
      raw.autonomous === true &&
        created.length === 5 &&
        old &&
        next &&
        old.member !== next.member &&
        old.account !== next.account &&
        replacement &&
        stop &&
        release &&
        Number(stop.at) <= Number(next.at) &&
        Number(release.at) <= Number(next.at),
      'newMemberRead',
    );
    check(
      requests.length >= 3 &&
        !contains(requests[0].input, raw.contribution) &&
        requests
          .slice(1)
          .some((r) => contains(r.input, raw.contribution) && contains(r.input, 'FETCHED_OBJECT')) &&
        raw.contribution !== raw.landed &&
        marker &&
        requests.every((r) => !contains(r, marker)) &&
        raw.privateContextAbsent === true,
      'newMemberRead',
    );
    check(
      closed?.slot === 'team-worker2' &&
        Number(closed.at) >= Number(clock.cutoff) &&
        !created.some((t) => t.slot === 'team-worker2' && t.generation === 2) &&
        !all.some((r) => String(r.account).startsWith('team-worker2-s')),
      'newMemberRead',
    );
    check(
      rows(raw.sessions).filter((s) => s.resumed === false).length === 5 &&
        raw.servicesReleased === true &&
        object(raw.resources).servicesRemoved === true,
      'released',
    );
    check(
      object(raw.ablation).after !== object(raw.ablation).ablated &&
        object(raw.ablation).before === input.probeText,
      'ablated',
    );
  }
}
