import { createHash } from 'node:crypto';

type Vector = { name: string; input: unknown; checks: string[] };
type Negative = { name: string; [key: string]: unknown };
type CurrentCase = { id: string; vectors: Vector[]; faults: Negative[] };
type Baseline = {
  minimum: { ids: number; vectors: number; assertions: number; negatives: number };
  cases: {
    id: string;
    vectors: { name: string; inputSha256: string; checks: string[] }[];
    negatives: { name: string; sha256: string }[];
  }[];
};
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(row)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(row[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const requireThat = (value: unknown, message: string): void => {
  if (!value) throw Error(message);
};

/** Check the frozen minimum against candidate fixtures. Additional cases and
 * assertions are allowed. A deliberate historical change needs its own record. */
export function verifyBaseline(baseline: Baseline, current: CurrentCase[]) {
  const actual = new Map(current.map((row) => [row.id, row]));
  requireThat(actual.size === current.length, 'Duplicate case identity');
  const result = { ids: baseline.cases.length, vectors: 0, assertions: 0, negatives: 0 };
  for (const frozen of baseline.cases) {
    const row = actual.get(frozen.id);
    requireThat(row, 'Missing case ' + frozen.id);
    const vectors = new Map(row!.vectors.map((vector) => [vector.name, vector]));
    const negatives = new Map(row!.faults.map((fault) => [fault.name, fault]));
    requireThat(
      vectors.size === row!.vectors.length && negatives.size === row!.faults.length,
      'Duplicate fixture identity',
    );
    for (const vector of frozen.vectors) {
      const observed = vectors.get(vector.name);
      requireThat(observed, 'Missing vector ' + frozen.id + '/' + vector.name);
      requireThat(
        digest(observed!.input) === vector.inputSha256,
        'Changed input ' + frozen.id + '/' + vector.name,
      );
      for (const check of vector.checks)
        requireThat(observed!.checks.includes(check), 'Missing assertion ' + frozen.id + '/' + check);
      result.vectors++;
      result.assertions += vector.checks.length;
    }
    for (const fault of frozen.negatives) {
      const observed = negatives.get(fault.name);
      requireThat(
        observed && digest(observed) === fault.sha256,
        'Changed negative ' + frozen.id + '/' + fault.name,
      );
      result.negatives++;
    }
  }
  requireThat(
    canonical(result) === canonical(baseline.minimum),
    'Frozen denominator differs from its manifest',
  );
  return result;
}
