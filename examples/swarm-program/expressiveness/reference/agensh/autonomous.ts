import {
  definePolicy,
  defineMedium,
  type Activation,
  type Agent,
  type Assembly,
  type Member,
  type DeliveryReceipt,
  type Json,
  type Program,
  type Grant,
} from '@anyswarm/core/build';
import type { SessionTool } from '@anyswarm/core/sessions';
import { RunClock } from './control.js';
export type Generation = {
  slot: string;
  account: string;
  generation: number;
  profile: string;
  kickoff: Json;
  admittedAt?: number;
};
export type SeatState = {
  member: Member;
  identity: Generation;
  readonly busy: boolean;
  failed: boolean;
  startedAt: number | undefined;
  lastEnd: number;
};
export type AutonomousOptions = {
  clock: RunClock;
  initial: readonly Generation[];
  now?: () => number;
  tickMs?: number;
  staggerMs?: number;
  tools?: readonly SessionTool[];
  media?: readonly { name: string; adapter: string; grants: readonly Grant[] }[];
  onMember(member: Agent, identity: Generation): void;
  retired(identity: Generation): Promise<boolean>;
  replace(identity: Generation, request: string, now: number): Promise<Generation | undefined>;
  /** Return queued external inputs by delivering them to this callback. Mark an
   * input reserved on queue insertion. Only recipient evidence consumes it. */
  dispatch(
    identity: Generation,
    deliver: (input: Json, receipt?: DeliveryReceipt) => Promise<void>,
    member: Member,
  ): Promise<void>;
  settled?(identity: Generation, failed: boolean): Promise<void>;
  tick?(seats: readonly SeatState[], now: number): Promise<void>;
  /** Capture the immutable deadline head before stopping writers. Export only
   * that captured head after positive stop and external credential revocation. */
  freeze?(): Promise<Json>;
  closed?(identity: Generation): Promise<void>;
  observe?(event: Record<string, unknown>): void;
};
const grant = [
  { topic: 'state', ops: ['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'] },
];
/** Shared-clock Agensh lifecycle. Business work stays with members. This
 * Policy delivers external input, observes explicit self-retirement and
 * replaces only an admitted generation; it does not select engineering tasks. */
export function autonomousProgram(options: AutonomousOptions): {
  program: Program<null>;
  seats: Map<string, SeatState>;
} {
  const now = options.now ?? Date.now,
    tickMs = options.tickMs ?? 1000,
    stagger = options.staggerMs ?? 30000,
    seats = new Map<string, SeatState>(),
    active = new Map<string, Activation>();
  const context = defineMedium({
    name: 'context',
    attached: 'context',
    grants: grant,
    tools: (options.tools ?? []).filter((t) => 'medium' in t.target && t.target.medium === 'context'),
  });
  const media = (options.media ?? []).map((spec) =>
    defineMedium({
      name: spec.name,
      attached: spec.adapter,
      grants: spec.grants,
      tools: (options.tools ?? []).filter((t) => 'medium' in t.target && t.target.medium === spec.name),
    }),
  );
  if (
    options.initial.length < 1 ||
    options.initial.length > 4 ||
    new Set(options.initial.map((i) => i.slot)).size !== options.initial.length ||
    !Number.isSafeInteger(tickMs) ||
    tickMs < 1 ||
    !Number.isSafeInteger(stagger) ||
    stagger < 0
  )
    throw Error('Invalid autonomous topology');
  const observe = (event: Record<string, unknown>) => options.observe?.({ ...event, at: now() });
  async function spawn(control: Assembly, identity: Generation) {
    const member = await control.spawn({
      name: identity.account,
      profile: identity.profile,
      use: [context, ...media],
    });
    options.onMember(member, identity);
    const state: SeatState = {
      member,
      identity,
      get busy() {
        return active.has(identity.slot);
      },
      failed: false,
      startedAt: undefined,
      lastEnd: now(),
    };
    seats.set(identity.slot, state);
    observe({
      kind: 'member.created',
      slot: identity.slot,
      account: identity.account,
      generation: identity.generation,
      member: member.id,
    });
    return state;
  }
  async function activate(
    control: Assembly,
    seat: SeatState,
    input: Json,
    key: string,
    delivery?: DeliveryReceipt,
  ) {
    const turn = await control.input(seat.member, input, {
      key,
      delivery: delivery && control.delivery(delivery),
    });
    active.set(seat.identity.slot, turn);
    observe({
      kind: 'turn.requested',
      slot: seat.identity.slot,
      generation: seat.identity.generation,
      member: seat.member.id,
      activation: turn.id,
    });
  }
  const starts = new Map(
    options.initial.map((identity, index) => [identity.slot, options.clock.started + index * stagger]),
  );
  let request = 0,
    finished = false;
  const program = definePolicy({
    name: 'agensh-autonomous',
    now,
    tickMs,
    failures: 'handle',
    async setup(s) {
      for (const identity of options.initial) await spawn(s, identity);
    },
    async onEvent(c, event) {
      if (finished) return;
      if (now() >= options.clock.end) {
        finished = true;
        const frozen = (await options.freeze?.()) ?? null;
        observe({ kind: 'deadline.frozen', deadline: options.clock.end });
        for (const seat of seats.values()) {
          await c.stop(seat.member);
          await options.closed?.(seat.identity);
        }
        await c.finish({ deadline: options.clock.end, frozen });
        return;
      }
      if ('turn' in event) {
        const seat = [...seats.values()].find(
          (s) => s.member.id === event.agent.id && s.member.generation === event.agent.generation,
        );
        const current = seat && active.get(seat.identity.slot);
        if (
          !seat ||
          !current ||
          current.id !== event.turn.id ||
          current.run !== event.turn.run ||
          current.generation !== event.turn.generation
        )
          return;
        if (event.kind === 'accepted') {
          seat.startedAt ??= event.at;
          return;
        }
        active.delete(seat.identity.slot);
        seat.lastEnd = event.at;
        if (event.kind === 'refused') return; // No execution or business settlement.
        seat.failed = event.kind !== 'settled';
        observe({
          kind: seat.failed ? 'turn.failed' : 'turn.settled',
          slot: seat.identity.slot,
          generation: seat.identity.generation,
          member: seat.member.id,
          activation: event.turn.id,
          outcome: 'activation.' + event.kind,
        });
        await options.settled?.(seat.identity, seat.failed);
        if (event.kind === 'unknown' || event.kind === 'cancelled')
          throw Error('Unconfirmed Agensh turn ' + event.kind);
        if (await options.retired(seat.identity)) {
          await c.stop(seat.member);
          const identity = seat.identity;
          const replacement = await options.replace(identity, 'retire-' + identity.generation, now());
          if (!replacement) {
            seat.failed = true;
            observe({ kind: 'slot.closed', slot: identity.slot, reason: 'no-admission' });
          } else {
            if (
              replacement.slot !== identity.slot ||
              replacement.generation <= identity.generation ||
              replacement.account === identity.account ||
              replacement.admittedAt === undefined ||
              !Number.isSafeInteger(replacement.admittedAt) ||
              !options.clock.canAdmit(replacement.admittedAt)
            )
              throw Error('Invalid successor');
            if (now() >= options.clock.end) await options.closed?.(replacement);
            else {
              await spawn(c, replacement);
              starts.set(replacement.slot, now());
              observe({
                kind: 'member.replaced',
                slot: replacement.slot,
                generation: replacement.generation,
              });
            }
          }
        }
      }
      for (const seat of seats.values()) {
        if (seat.failed || seat.busy || !c.idle(seat.member)) continue;
        if (seat.startedAt === undefined) {
          if (now() < (starts.get(seat.identity.slot) ?? options.clock.started)) continue;
          await activate(
            c,
            seat,
            seat.identity.kickoff,
            'kickoff-' + seat.identity.slot + '-' + seat.identity.generation + '-' + ++request,
          );
        } else
          await options.dispatch(
            seat.identity,
            (input, receipt) => activate(c, seat, input, 'input-' + ++request, receipt),
            seat.member,
          );
      }
      if (now() < options.clock.end) await options.tick?.([...seats.values()], now());
    },
  });
  return { program, seats };
}
