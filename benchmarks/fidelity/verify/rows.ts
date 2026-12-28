import { canonical, isObject, requireValue } from '../model.ts';

export type Row = Record<string, unknown>;
export function rows(value: unknown): Row[] {
  requireValue(Array.isArray(value) && value.every(isObject), 'Missing independent raw evidence');
  return value;
}
export function asRow(value: unknown): Row {
  requireValue(isObject(value), 'Missing evidence object');
  return value;
}
export const same = (a: unknown, b: unknown) =>
  a !== undefined && b !== undefined && canonical(a) === canonical(b);

/** A missing optional field has no attributes. Malformed records in a list
 * must fail verification, never disappear from counts or ownership tests. */
export const optionalRow = (value: unknown): Row => (isObject(value) ? value : {});
