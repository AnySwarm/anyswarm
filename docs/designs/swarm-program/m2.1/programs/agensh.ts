// After materialization this file sits beside the Agensh modules it imports.
// All imports are types so that Node 24 can also run the standalone policy tests.
import type { Activation, Agent, Json } from '@anyswarm/core/build';
import type { Access, Policy, Receipt, Swarm } from './sdk.js';
import type { MemberSpec } from './program.js';
import type { RunClock } from './control.js';

export function collaboration(o: {
  members: readonly MemberSpec[];
  context: Access;
  register?(agent: Agent, spec: MemberSpec): void;
}): Policy {
  return {
    name: 'agensh-collaboration',
    async setup(s) {
      for (const spec of o.members) {
        const member = await s.spawn({
          name: spec.name,
          profile: spec.profile,
          use: [o.context],
          prompt: spec.input,
        });
        o.register?.(member, spec); // The Host's setup barrier still holds.
      }
    },
  };
}

export type Generation = {
  slot: string;
  account: string;
  generation: number;
  profile: string;
  kickoff: Json;
  admittedAt?: number;
};
export type SeatState = {
  member: Agent;
  identity: Generation;
  due: number;
  turn?: Activation;
  readonly busy: boolean;
  failed: boolean;
  startedAt?: number;
  lastEnd: number;
};
export interface Options {
  initial: readonly Generation[];
  clock: RunClock;
  now?: () => number;
  tickMs?: number;
  staggerMs?: number;
  media?: readonly Access[];
  onMember(member: Agent, identity: Generation): void;
  retired(id: Generation): Promise<boolean>;
  replace(id: Generation, key: string, at: number): Promise<Generation | undefined>;
  inbox?: { peek(id: Generation, member: Agent): Promise<{ value: Json; receipt: Receipt } | undefined> };
  settled?(id: Generation, failed: boolean): Promise<void>;
  tick?(seats: readonly SeatState[], at: number): Promise<void>;
  freeze?(deadline: number): Promise<Json>;
  closed?(id: Generation): Promise<void>;
  archive?(head: Json): Promise<void>;
  observe?(event: Record<string, unknown>): void;
  retryFull?: boolean;
}

export function agensh(o: Options & { context: Access; seats?: Map<string, SeatState> }): Policy {
  const {
    initial,
    clock,
    now = Date.now,
    tickMs = 1000,
    staggerMs = 30000,
    seats = new Map<string, SeatState>(),
  } = o;
  if (
    !initial.length ||
    initial.length > 4 ||
    new Set(initial.map((x) => x.slot)).size !== initial.length ||
    !Number.isSafeInteger(tickMs) ||
    tickMs < 1 ||
    !Number.isSafeInteger(staggerMs) ||
    staggerMs < 0
  )
    throw Error('Invalid autonomous topology');
  const log = (kind: string, data: object) => o.observe?.({ kind, ...data, at: now() });
  async function join(s: Swarm, identity: Generation, due: number) {
    const { account, profile, slot, generation } = identity;
    const member = await s.spawn({ name: account, profile, use: [o.context, ...(o.media ?? [])] });
    o.onMember(member, identity);
    seats.set(slot, {
      member,
      identity,
      due,
      get busy() {
        return this.turn !== undefined;
      },
      failed: false,
      lastEnd: now(),
    });
    log('member.created', { slot, generation, account, member: member.id });
  }
  async function retire(s: Swarm, seat: SeatState) {
    const { identity: id, member } = seat;
    await s.stop(member);
    seats.delete(id.slot);
    // rotate owns admission and revocation. Pre-retiring here suppresses the successor.
    const next = await o.replace(id, 'retire-' + id.generation, now());
    if (!next) return log('slot.closed', { slot: id.slot, reason: 'no-admission' });
    if (
      next.slot !== id.slot ||
      next.generation <= id.generation ||
      next.account === id.account ||
      next.admittedAt === undefined ||
      !Number.isSafeInteger(next.admittedAt) ||
      !clock.canAdmit(next.admittedAt)
    )
      throw Error('Invalid successor');
    if (now() >= clock.end) return o.closed?.(next);
    await join(s, next, now());
    log('member.replaced', { slot: next.slot, generation: next.generation });
  }
  return {
    name: 'agensh-autonomous',
    tickMs,
    failures: 'handle',
    async setup(s) {
      for (const [i, id] of initial.entries()) await join(s, id, clock.started + i * staggerMs);
    },
    async onEvent(s, e) {
      if (now() >= clock.end) {
        const frozen = (await o.freeze?.(clock.end)) ?? null;
        log('deadline.frozen', { deadline: clock.end });
        for (const seat of seats.values()) {
          await s.stop(seat.member);
          await o.closed?.(seat.identity);
        }
        await o.archive?.(frozen);
        return s.finish({ deadline: clock.end, frozen });
      }
      if ('turn' in e) {
        const seat = [...seats.values()].find((x) => x.member.id === e.agent.id);
        if (
          !seat ||
          !seat.turn ||
          seat.turn.id !== e.turn.id ||
          seat.turn.run !== e.turn.run ||
          seat.turn.generation !== e.turn.generation
        )
          return;
        if (e.kind === 'accepted') {
          seat.startedAt ??= e.at;
          return;
        }
        seat.turn = undefined;
        seat.failed = e.kind !== 'settled';
        seat.lastEnd = e.at;
        const { identity: id } = seat;
        log(seat.failed ? 'turn.failed' : 'turn.settled', {
          slot: id.slot,
          generation: id.generation,
          member: seat.member.id,
          activation: e.turn.id,
          outcome: 'activation.' + e.kind,
        });
        await o.settled?.(id, seat.failed);
        if (e.kind === 'unknown' || e.kind === 'cancelled') throw Error('Unconfirmed Agensh turn ' + e.kind);
        if (await o.retired(id)) await retire(s, seat);
      }
      for (const seat of seats.values()) {
        const { member, identity: id } = seat;
        if (seat.failed || seat.busy || !s.idle(member) || now() < seat.due || now() >= clock.end) continue;
        const first = seat.startedAt === undefined;
        const item = first ? undefined : await o.inbox?.peek(id, member);
        if (!first && !item) continue;
        if (now() >= clock.end) {
          item?.receipt.resolve('release');
          continue;
        }
        try {
          seat.turn = item
            ? await s.input(member, item.value, { delivery: item.receipt })
            : await s.input(member, id.kickoff);
          log('turn.requested', {
            slot: id.slot,
            generation: id.generation,
            member: member.id,
            activation: seat.turn.id,
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'FULL' || !o.retryFull) throw error;
        }
      }
      if (now() < clock.end) await o.tick?.([...seats.values()], now());
    },
  };
}
