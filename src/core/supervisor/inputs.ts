import { randomUUID } from 'node:crypto';
import type { Activation, Agent, Controls, Json, Request } from '../../contracts/sdk.js';
import type {
  ControlEvent,
  Delivery,
  DeliveryReceipt,
  InputOptions,
  Member,
  Turn,
} from '../../contracts/policy.js';
import { check, fingerprint, failure } from './commands.js';

/** Application code never receives this admission hook. The scheduler invokes
 * it synchronously after checking capacity, before a turn can be dispatched. */
export const admissions = new WeakMap<Request, (ref: Activation) => void>();
type Admission = {
  state: 'reserving' | 'queued' | 'refunding' | 'unknown';
  result: PromiseWithResolvers<Turn>;
};
type Version = { key: string; hash: string; turn: Turn; admission: Admission };
type Record = {
  version?: Version;
  receipt?: DeliveryReceipt;
  token?: Delivery;
  agent: Agent;
  turn: Turn;
  admission: Admission;
};
export class Inputs {
  private readonly used = new WeakMap<Delivery, Turn>();
  private readonly tokens = new WeakMap<Delivery, DeliveryReceipt>();
  issue(receipt: DeliveryReceipt): Delivery {
    const token = Object.freeze({}) as Delivery;
    check(
      receipt &&
        typeof receipt.reserve === 'function' &&
        typeof receipt.settled === 'function' &&
        typeof receipt.refused === 'function',
      'INVALID',
    );
    this.tokens.set(
      token,
      Object.freeze({
        id: receipt.id,
        recipient: Object.freeze({ ...receipt.recipient }),
        reserve: receipt.reserve.bind(receipt),
        settled: receipt.settled.bind(receipt),
        refused: receipt.refused.bind(receipt),
      }),
    );
    return token;
  }
  private readonly turns = new Map<string, Record>();
  private readonly versions = new Map<string, Map<string, Version>>();
  private readonly confirmed = new Map<string, Version>();
  private readonly reserving = new Set<string>();
  readonly pending = new Set<string>();
  readonly unresolved = new Set<string>();

  busy(member: Agent) {
    return (
      this.reserving.has(member.id) ||
      [...this.turns.values()].some((r) => r.receipt && r.agent.id === member.id)
    );
  }
  async enqueue(
    s: Controls,
    member: Member,
    value: Json,
    initial: boolean,
    options: InputOptions,
    idle: () => boolean,
  ): Promise<Turn | null> {
    const { ifIdle, key } = options;
    const delivery = options.delivery && this.tokens.get(options.delivery);
    check(options.delivery === undefined || !!delivery, 'UNSUPPORTED');
    check(
      Object.keys(options).every((k) => ['ifIdle', 'key', 'delivery'].includes(k)),
      'UNSUPPORTED',
    );
    check(ifIdle === undefined || typeof ifIdle === 'boolean', 'INVALID');
    if (delivery !== undefined) {
      check(
        delivery &&
          typeof delivery.id === 'string' &&
          delivery.id.length > 0 &&
          typeof delivery.reserve === 'function' &&
          typeof delivery.refused === 'function' &&
          typeof delivery.settled === 'function',
        'UNSUPPORTED',
      );
      const a = delivery.recipient;
      check(
        a?.kind === 'agent' &&
          member.run === a.run &&
          member.id === a.id &&
          member.generation === a.generation,
        'DENIED',
      );
    }
    const used = options.delivery && this.used.get(options.delivery);
    const id = member.id;
    let hash = '';
    if (key !== undefined) {
      check(typeof key === 'string' && !!key && key.length <= 65536, 'INVALID');
      hash = fingerprint([value, delivery?.id ?? null]);
      const prev = this.versions.get(id)?.get(key) ?? this.confirmed.get(id);
      if (prev?.key === key) {
        check(prev.hash === hash && (!used || used.id === prev.turn.id), 'CONFLICT');
        if (this.unresolved.has(prev.turn.id) || ['refunding', 'unknown'].includes(prev.admission.state))
          throw failure('UNKNOWN', prev.turn.id);
        return prev.admission.state === 'queued' ? prev.turn : prev.admission.result.promise;
      }
    }
    // A spent token can join its own admission but never reserve a second prefix.
    check(!used, 'CONFLICT');
    if (ifIdle && !idle()) return null;
    check(!this.reserving.has(id), 'CONFLICT');
    const req = { requestId: randomUUID() };
    let turn: Turn | undefined;
    let admission: Admission | undefined;
    admissions.set(req, (ref) => {
      turn = Object.freeze({ ...ref, initial });
      admission = { state: 'reserving', result: Promise.withResolvers<Turn>() };
      // A synchronous reserve may reenter input before its caller can await.
      // Attach a rejection handler even when no duplicate joins this attempt.
      void admission.result.promise.catch(() => {});
      const version = key !== undefined ? { key, hash, turn, admission } : undefined;
      if (version) {
        let versions = this.versions.get(id);
        if (!versions) this.versions.set(id, (versions = new Map()));
        versions.set(version.key, version);
      }
      if (delivery || version)
        this.turns.set(turn.id, {
          agent: member,
          turn,
          receipt: delivery,
          token: options.delivery,
          version,
          admission,
        });
      if (delivery) {
        // The callback can persist its prefix before throwing. Claim the identity
        // first so synchronous reentry or uncertain rollback cannot admit it twice.
        this.used.set(options.delivery!, turn);
        this.pending.add(turn.id);
        this.reserving.add(id);
        try {
          const result: unknown = delivery.reserve(turn, structuredClone(value));
          if (
            result &&
            (typeof result === 'object' || typeof result === 'function') &&
            typeof (result as PromiseLike<unknown>).then === 'function'
          ) {
            void Promise.resolve(result).catch(() => {});
            throw failure('UNKNOWN', turn.id);
          }
        } catch (error) {
          // Publish failure before the async command unwinds. An immediate
          // duplicate must not observe the reserved identity as queued work.
          admission.state = (error as { code?: string }).code === 'FULL' ? 'refunding' : 'unknown';
          this.unresolved.add(turn.id);
          throw error;
        } finally {
          this.reserving.delete(id);
        }
      }
    });
    try {
      const ref = await s.activate(member, value, req);
      check(turn && admission && turn.id === ref.id, 'UNKNOWN');
      admission.state = 'queued';
      admission.result.resolve(turn);
      return turn;
    } catch (error) {
      // A trusted reservation can refuse before insertion, after recording
      // the prefix. A failed refund is uncertain and must block a retry.
      if (admission) admission.state = 'unknown';
      if (turn && delivery) this.unresolved.add(turn.id);
      if (turn && delivery && (error as { code?: string }).code === 'FULL') {
        admission!.state = 'refunding';
        try {
          await delivery.refused(turn);
          this.release(this.turns.get(turn.id)!);
        } catch {
          this.unresolved.add(turn.id);
          const unknown = failure('UNKNOWN', turn.id);
          admission!.state = 'unknown';
          admission!.result.reject(unknown);
          throw unknown;
        }
      }
      const result = turn && delivery && this.turns.has(turn.id) ? failure('UNKNOWN', turn.id) : error;
      admission?.result.reject(result);
      throw result;
    } finally {
      admissions.delete(req);
    }
  }

  private release(record: Record) {
    this.pending.delete(record.turn.id);
    this.unresolved.delete(record.turn.id);
    if (record.token) this.used.delete(record.token);
    if (record.version) this.versions.get(record.agent.id)?.delete(record.version.key);
    this.turns.delete(record.turn.id);
  }

  async resolve(event: ControlEvent) {
    if (!('turn' in event) || event.kind === 'accepted') return;
    const record = this.turns.get(event.turn.id);
    if (!record) return;
    const { agent, turn, receipt, version } = record;
    check(agent.id === event.agent.id && agent.generation === event.agent.generation, 'UNKNOWN');
    if (receipt) {
      try {
        if (event.kind === 'settled') await receipt.settled(turn);
        else if (event.kind === 'refused') {
          record.admission.state = 'refunding';
          this.unresolved.add(turn.id);
          await receipt.refused(turn);
        } else return;
      } catch (error) {
        this.unresolved.add(turn.id);
        throw error;
      }
      if (event.kind === 'refused') return this.release(record);
      this.pending.delete(turn.id);
    }
    if (version) {
      this.versions.get(agent.id)?.delete(version.key);
      if (event.kind === 'settled') this.confirmed.set(agent.id, version);
    }
    this.turns.delete(turn.id);
  }
}
