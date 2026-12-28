import {
  isObject,
  identity,
  type Case,
  type Difference,
  type Observation,
  type Side,
  type Vector,
} from '../model.ts';

function coordinates(event: Observation) {
  return {
    actor: event.actor ?? 'system',
    generation: event.generation ?? 0,
    turn: event.turn ?? 0,
    logicalMs: event.logicalMs ?? 0,
    kind: event.kind ?? 'observation',
    causeIds: event.causeIds ?? [],
    outcome: event.outcome ?? 'observed',
  };
}
function rawRef(side: Side, id: string, vector: string, index: number) {
  return `${side}/${id}/observations/${vector}.json#/events/${index}`;
}

export function journal(side: Side, id: string, vectors: Map<string, Observation[]>) {
  let seq = 0;
  return [...vectors].flatMap(([vector, events]) =>
    events.map((e, i) => ({
      case: id,
      side,
      seq: ++seq,
      vector,
      ...coordinates(e),
      target: e.key,
      payloadDigest: identity(e.value),
      rawRef: rawRef(side, id, vector, i),
    })),
  );
}

type Point = { path: string; expected: unknown; observed: unknown; actor?: string; time?: number };
function mismatch(a: unknown, b: unknown, epsilon: number, path: string): Point | undefined {
  if (a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= epsilon)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const leaf = mismatch(a[i], b[i], epsilon, path + '/' + i);
      if (leaf) return leaf;
    }
    return;
  }
  if (isObject(a) && isObject(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const leaf = mismatch(
        Object.hasOwn(a, k) ? a[k] : undefined,
        Object.hasOwn(b, k) ? b[k] : undefined,
        epsilon,
        path + '/' + k,
      );
      if (leaf) return leaf;
    }
    return;
  }
  // An extra dispatch may precede the clock tick that observed it.
  const action = isObject(b) ? b : isObject(a) ? a : undefined;
  return {
    path,
    expected: a === undefined ? { absent: true } : a,
    observed: b === undefined ? { absent: true } : b,
    actor: typeof action?.agent === 'string' ? action.agent : undefined,
    time: typeof action?.at === 'number' ? action.at : undefined,
  };
}

export function compareVector(
  row: Case,
  vector: Vector,
  ref: Observation[],
  candidate: Observation[],
): Difference[] {
  const differences: Difference[] = [];
  // Checks name independent observations. Each ordered payload retains its causal ordering.
  for (const key of vector.checks) {
    const i = ref.findIndex((e) => e.key === key),
      j = candidate.findIndex((e) => e.key === key);
    const a = ref[i],
      b = candidate[j];
    const actual = coordinates(b ?? a ?? { key, value: null });
    const point =
      !a || !b
        ? { path: '/', expected: a?.value ?? { absent: true }, observed: b?.value ?? { absent: true } }
        : (mismatch(coordinates(a), actual, 0, '') ??
          mismatch(a.value, b.value, vector.numeric?.includes(key) ? 1e-9 : 0, '/value'));
    if (!point) continue;
    differences.push({
      assertion: key,
      id: row.id,
      vector: vector.name,
      basis: vector.local?.includes(key) ? 'local' : row.basis,
      owner: row.owner,
      actor: point.actor ?? actual.actor,
      generation: actual.generation,
      logicalMs: point.time ?? actual.logicalMs,
      expected: point.expected,
      observed: point.observed,
      path: point.path,
      referenceEvent: rawRef('ref', row.id, vector.name, i),
      candidateEvent: rawRef('candidate', row.id, vector.name, j),
    });
  }
  return differences;
}
