import type { Action, AttachedMedium } from '../../contracts/ports.js';
import type { Operation, Status } from '../../contracts/sdk.js';
import { matchesEffect } from '../../media/index.js';

/** Operator-only, payload-free attempt history. Pending writes survive rolling diagnostics. */
export class Operations {
  readonly #attempts = new Map<string, Operation>();
  readonly #queries = new Map<
    string,
    {
      resolve: NonNullable<AttachedMedium['resolve']>;
      target: Action['medium'];
    }
  >();
  readonly #resolved = new Map<string, Status>();
  readonly #completed = new Set<string>();
  readonly #checkReply = new Set<string>();
  total = 0;

  begin(a: Action, endpoint?: AttachedMedium) {
    this.total++;
    this.#completed.delete(a.operationId);
    this.#attempts.set(a.operationId, {
      operationId: a.operationId,
      attemptId: a.attemptId,
      medium: a.medium.id,
      op: a.op,
      subject: a.subject,
      generation: a.generation,
      turn: a.activation?.id,
      state: 'pending',
      boundary: endpoint ? 'adapter' : 'transaction',
    });
    if (endpoint?.queryAfterReply && endpoint.resolve) this.#checkReply.add(a.operationId);
    if (endpoint?.resolve)
      this.#queries.set(a.operationId, { resolve: endpoint.resolve.bind(endpoint), target: a.medium });
  }
  canResolve(id: string) {
    return this.#checkReply.has(id);
  }
  end(id: string, state: Status['state'], effect?: Status['effect'], pending = false) {
    const op = this.#attempts.get(id);
    // A service proof is authoritative even if the original invoke still awaits
    // its response. That caller may fail, but cannot downgrade the proven effect.
    if (!op || this.#resolved.has(id)) return;
    op.state = state;
    op.effect = effect;
    if (pending) return;
    this.#checkReply.delete(id);
    this.#queries.delete(id);
    this.#completed.delete(id);
    this.#completed.add(id);
    if (this.#completed.size > 256) {
      const first = this.#completed.keys().next().value!;
      this.#completed.delete(first);
      this.#attempts.delete(first);
    }
  }
  snapshot() {
    return [...this.#attempts.values()].map((row) => ({ ...row }));
  }
  lookup(id: string) {
    return this.#resolved.get(id);
  }
  async reconcile(pending: Set<string>, signal: AbortSignal, deadline: number) {
    const live = () => !signal.aborted && performance.now() < deadline;
    for (const [id, query] of this.#queries) {
      if (!live()) return;
      if (!pending.has(id)) continue;
      try {
        // Concurrent reconcile callers join one supervisor pass. A timed-out
        // adapter may ignore cancellation, so recheck the pass before publishing.
        const status = await query.resolve(id, signal);
        if (!live()) return;
        if (!pending.has(id) || !matchesEffect(status, id, query.target)) continue;
        this.end(id, status.state, status.effect);
        this.#resolved.set(id, {
          operationId: id,
          state: status.state,
          effect: status.effect,
          receiptRef: status.receiptRef,
          ...(status.target !== undefined && { target: query.target }),
        });
        pending.delete(id);
      } catch {
        /* A failed status check provides no new evidence. */
      }
    }
  }
}
