import { isObject, requireValue, type Fault } from '../model.ts';

/** Change just the observed action or state in a full copy. Explicit paths
 * prevent a misspelled coordinate from turning into an irrelevant new field. */
export function inject(original: unknown, fault: Fault): unknown {
  if (!fault.path) return structuredClone(fault.value);
  const copy = structuredClone(original);
  let cursor = copy;
  for (const key of fault.path.slice(0, -1)) {
    requireValue(
      (Array.isArray(cursor) || isObject(cursor)) && Object.hasOwn(cursor, key),
      'Missing fault coordinate',
    );
    cursor = (cursor as Record<string, unknown>)[String(key)];
  }
  const last = fault.path.at(-1)!;
  if (Array.isArray(cursor)) {
    requireValue(typeof last === 'number' && Number.isSafeInteger(last) && last >= 0, 'Invalid array coordinate');
    requireValue(last < cursor.length || (last === cursor.length && fault.edit === 'add'), 'Absent array element');
    if (fault.edit === 'remove') cursor.splice(last, 1);
    else if (fault.edit === 'add') cursor.splice(last, 0, fault.value);
    else cursor[last] = fault.value;
  } else {
    requireValue(
      isObject(cursor) && typeof last === 'string' && Object.hasOwn(cursor, last) && !fault.edit,
      'Invalid object coordinate',
    );
    cursor[last] = fault.value;
  }
  return copy;
}
