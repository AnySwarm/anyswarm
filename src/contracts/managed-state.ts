import type { ManagedWrite } from './ports.js';
import { reject } from './commands.js';

type Cell = { value: unknown };
type Scope = { guard: () => void; changes?: Map<Cell, unknown> };
const transactions = new WeakMap<ManagedWrite, Scope>();

/** An in-process view. Stage a separate draft, never mutate the published value.
 * Use tx.put for durable state. Multiple stages in one transaction publish the last. */
export function managedState<T>(initial: T) {
  const cell = { value: initial };
  return Object.freeze({
    get value(): T {
      return cell.value;
    },
    stage(tx: ManagedWrite, next: T) {
      const scope = transactions.get(tx);
      if (!scope) reject('CLOSING');
      scope.guard();
      (scope.changes ??= new Map()).set(cell, next);
    },
  });
}

/** @internal Only the Media owner can open or commit a scope. No user code
 * executes between SQLite commit and publication of the staged references. */
export function openState(tx: ManagedWrite, guard: () => void) {
  transactions.set(tx, { guard });
}

/** @internal */
export function closeState(tx: ManagedWrite, committed: boolean) {
  const scope = transactions.get(tx);
  transactions.delete(tx);
  if (committed && scope?.changes) for (const [cell, next] of scope.changes) cell.value = next;
}
