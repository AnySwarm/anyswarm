import { randomUUID } from 'node:crypto';
import type { Activation, Agent, Controls, Json, Request } from '../../contracts/sdk.js';
import type { ControlEvent, DeliveryReceipt, InputOptions, Member, Turn } from '../../contracts/policy.js';
import { check, fingerprint } from './commands.js';

/** Application code never receives this admission hook. The scheduler invokes
 * it synchronously after checking capacity, before a turn can be dispatched. */
export const admissions = new WeakMap<Request, (ref: Activation) => void>();
type Version = { key: string; hash: string; turn: Turn };
type Record = { version?: Version; receipt?: DeliveryReceipt; agent: Agent; turn: Turn };
export class Inputs {
  private readonly turns = new Map<string, Record>();
  private readonly versions = new Map<string, Map<string, Version>>();
  private readonly confirmed = new Map<string, Version>();
  private readonly reserving = new Set<string>();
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
    const { ifIdle, key, delivery } = options;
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
    const id = member.id;
    let hash = '';
    if (key !== undefined) {
      check(typeof key === 'string' && !!key && key.length <= 65536, 'INVALID');
      hash = fingerprint([value, delivery?.id ?? null]);
      const prev = this.versions.get(id)?.get(key) ?? this.confirmed.get(id);
      if (prev?.key === key) {
        check(prev.hash === hash, 'CONFLICT');
        return prev.turn;
      }
    }
    if (ifIdle && !idle()) return null;
    check(!this.reserving.has(id), 'CONFLICT');
    const req = { requestId: randomUUID() };
    let turn: Turn | undefined;
    admissions.set(req, (ref) => {
      turn = Object.freeze({ ...ref, initial });
      if (delivery) {
        this.reserving.add(id);
        try {
          delivery.reserve(turn, structuredClone(value));
        } finally {
          this.reserving.delete(id);
        }
        this.unresolved.add(turn.id);
      }
      const version = key !== undefined ? { key, hash, turn } : undefined;
      if (version) {
        let versions = this.versions.get(id);
        if (!versions) this.versions.set(id, (versions = new Map()));
        versions.set(version.key, version);
      }
      if (delivery || version) this.turns.set(turn.id, { agent: member, turn, receipt: delivery, version });
    });
    try {
      const ref = await s.activate(member, value, req);
      check(turn && turn.id === ref.id, 'UNKNOWN');
      return turn;
    } finally {
      admissions.delete(req);
    }
  }

  async resolve(event: ControlEvent) {
    if (!('turn' in event) || event.kind === 'accepted') return;
    const record = this.turns.get(event.turn.id);
    if (!record) return;
    const { agent, turn, receipt, version } = record;
    check(agent.id === event.agent.id && agent.generation === event.agent.generation, 'UNKNOWN');
    if (receipt) {
      if (event.kind === 'settled') await receipt.settled(turn);
      else if (event.kind === 'refused') await receipt.refused(turn);
      else return;
      this.unresolved.delete(turn.id);
    }
    if (version) {
      this.versions.get(agent.id)?.delete(version.key);
      if (event.kind === 'settled') this.confirmed.set(agent.id, version);
    }
    this.turns.delete(turn.id);
  }
}
