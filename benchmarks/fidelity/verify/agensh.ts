import type { Captured } from '../process.ts';
import type { Vector } from '../model.ts';
type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter((v): v is Row => !!v && typeof v === 'object') : [];
const object = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {});
const contains = (value: unknown, text: unknown) =>
  typeof text === 'string' && !!text && JSON.stringify(value).includes(text);
const recipientInput = (request: Row) => {
  const values =
    typeof request.input === 'string'
      ? [request.input]
      : rows(request.input)
          .filter((row) => row.role === 'user')
          .flatMap((row) => rows(row.content).map((item) => item.text));
  for (const value of values.reverse())
    if (typeof value === 'string')
      try {
        const parsed = JSON.parse(value);
        if (parsed.actor === 'worker2' && Array.isArray(parsed.inline)) return parsed as Row;
      } catch {}
  return {};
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
    const actual = historyIn(requests).at(-1) ?? [],
      delivery = recipientInput(requests[0] ?? {}),
      inline = rows(delivery.inline);
    check(inline.map((row) => row.id).join(',') === expected.slice(count === 32 ? 0 : 1).join(','), 'inline');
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
