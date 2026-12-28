import type { Action, AttachedMedium } from '../../contracts/ports.js';
import type { Operation, Status } from '../../contracts/sdk.js';

/** Operator-only, payload-free attempt history. Pending writes survive rolling diagnostics. */
export class Operations {
  readonly #attempts = new Map<string, Operation>();
  readonly #queries = new Map<string, (id: string) => Promise<Status>>();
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
    if (endpoint?.resolve) this.#queries.set(a.operationId, endpoint.resolve.bind(endpoint));
  }
  canResolve(id: string) {
    return this.#checkReply.has(id);
  }
  end(id: string, state: Status['state'], effect?: Status['effect'], pending = false) {
    const op = this.#attempts.get(id);
    if (!op) return;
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
    return this.#resolved.get(id) ?? this.#attempts.get(id);
  }
  async reconcile(pending: Set<string>) {
    for (const [id, query] of this.#queries) {
      if (!pending.has(id)) continue;
      try {
        const status = await query(id);
        if (
          status.operationId !== id ||
          !status.receiptRef ||
          typeof status.receiptRef !== 'string' ||
          status.receiptRef.length > 256 ||
          !(
            (status.state === 'confirmed' && status.effect === 'committed') ||
            (status.state === 'rejected' && status.effect === 'not_committed')
          )
        )
          continue;
        this.#resolved.set(id, {
          operationId: id,
          state: status.state,
          effect: status.effect,
          receiptRef: status.receiptRef,
        });
        this.end(id, status.state, status.effect);
        pending.delete(id);
      } catch {
        /* A failed status check provides no new evidence. */
      }
    }
  }
}
