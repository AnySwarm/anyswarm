import { createHash, randomUUID } from 'node:crypto';
import type { CommandFailure, Lookup, Request, Status, Target } from '../../contracts/sdk.js';
import { stableStringify } from '../../protocol/stable-json.js';
import { commandCode, failure, ManagedRollback } from '../../contracts/commands.js';
export { failure, same } from '../../contracts/commands.js';

export function check(condition: unknown, code: CommandFailure['code'] = 'DENIED'): asserts condition {
  if (!condition) throw failure(code);
}

export function identifier(value: unknown): asserts value is string {
  check(typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value), 'INVALID');
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

type Entry = { owner: string; hash: string; status: Status; work: Promise<unknown> };

/** Reserve before entering user or adapter code, including synchronous re-entry. */
export class Commands {
  private readonly requests = new Map<string, Entry>();
  private readonly operations = new Map<string, Entry>();

  async run<T>(
    owner: string,
    req: Request,
    args: unknown[],
    perform: (operationId: string) => T | Promise<T>,
    original?: string,
  ): Promise<T> {
    identifier(req?.requestId);
    const id = JSON.stringify([owner, req.requestId]);
    const hash = fingerprint(args);
    const prior = this.requests.get(id);
    if (prior) {
      check(prior.hash === hash, 'CONFLICT');
      if (prior.status.effect !== 'not_committed') return structuredClone((await prior.work) as T);
      // Re-enter only a confirmed rollback. Keep the request reservation and
      // logical identity while concurrent retries join the new attempt.
      original = prior.status.operationId;
    }
    const operationId = original ?? randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const entry: Entry = { owner, hash, status: { operationId, state: 'pending' }, work: promise };
    this.requests.set(id, entry);
    this.operations.set(operationId, entry);
    try {
      const result = await perform(operationId);
      const receipt = result as { effect?: string; version?: string; kind?: string; status?: string } | undefined;
      const stopping = args[0] === 'stop' || args[0] === 'stopAgent' || args[0] === 'interrupt';
      entry.status.state = stopping && receipt?.status === 'pending' ? 'pending' : 'confirmed';
      if (receipt?.kind) entry.status.target = result as Target;
      if (receipt?.effect === 'committed' || receipt?.effect === 'unverified') entry.status.effect = receipt.effect;
      if (typeof receipt?.version === 'string') entry.status.version = receipt.version;
      resolve(structuredClone(result));
    } catch (error) {
      const code = commandCode(error, 'UNKNOWN');
      entry.status.state = code === 'UNKNOWN' ? 'unknown' : 'rejected';
      if (code === 'UNKNOWN') entry.status.effect = 'unknown';
      if (error instanceof ManagedRollback && error.operationId === operationId)
        entry.status.effect = 'not_committed';
      reject(Object.assign(failure(code, operationId), { requestId: req.requestId }));
    }
    return structuredClone(await promise);
  }

  lookup(owner: string, key: Lookup) {
    const entry =
      'operationId' in key
        ? this.operations.get(key.operationId)
        : this.requests.get(JSON.stringify([owner, key.requestId]));
    return entry && entry.owner === owner ? structuredClone(entry.status) : undefined;
  }
}
