import { createHash, randomUUID } from 'node:crypto';
import type { CommandFailure, Lookup, Request, Status, Target } from '../../contracts/sdk.js';
import { stableStringify } from '../../protocol/stable-json.js';

export function failure(code: CommandFailure['code'], operationId?: string) {
  return Object.assign(new Error(code), { code, operationId, retryable: code === 'FULL' || code === 'UNAVAILABLE' });
}

export function check(condition: unknown, code: CommandFailure['code'] = 'DENIED'): asserts condition {
  if (!condition) throw failure(code);
}

export function identifier(value: unknown): asserts value is string {
  check(typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value), 'INVALID');
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function same(a: Target, b: Target) {
  return a.kind === b.kind && a.run === b.run && a.generation === b.generation && a.id === b.id;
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
  ): Promise<T> {
    identifier(req?.requestId);
    const id = JSON.stringify([owner, req.requestId]);
    const hash = fingerprint(args);
    const prior = this.requests.get(id);
    if (prior) {
      check(prior.hash === hash, 'CONFLICT');
      return structuredClone((await prior.work) as T);
    }
    const operationId = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const entry: Entry = { owner, hash, status: { operationId, state: 'pending' }, work: promise };
    this.requests.set(id, entry);
    this.operations.set(operationId, entry);
    try {
      const result = await perform(operationId);
      const receipt = result as { effect?: string; version?: string; kind?: string } | undefined;
      entry.status.state = 'confirmed';
      if (receipt?.kind) entry.status.target = result as Target;
      if (receipt?.effect === 'committed' || receipt?.effect === 'unverified') entry.status.effect = receipt.effect;
      if (typeof receipt?.version === 'string') entry.status.version = receipt.version;
      resolve(structuredClone(result));
    } catch (error) {
      const code = (error as CommandFailure)?.code ?? 'UNKNOWN';
      entry.status.state = code === 'UNKNOWN' ? 'unknown' : 'rejected';
      if (code === 'UNKNOWN') entry.status.effect = 'unknown';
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
